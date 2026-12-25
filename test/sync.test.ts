// Order flow against a fake Shopify Admin API and a fake Lenden server, on a throwaway database.
import "./env";
import { before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import db from "../app/db.server";
import { LendenError, type CreatePaymentBody, type LendenApi, type LendenPayment } from "../app/lenden/api.server";
import { saveSettings, getSettings, DEFAULT_METHOD_NAME } from "../app/lenden/settings.server";
import { verifyPayLink } from "../app/lenden/links.server";
import { orderState } from "../app/lenden/extension.server";
import type { AdminClient } from "../app/lenden/shopify-orders.server";
import {
  applyPayment,
  closeStalePayment,
  ensurePayment,
  type ShopContext,
} from "../app/lenden/sync.server";

const SHOP = "test-shop.myshopify.com";

// ---- fake Lenden --------------------------------------------------------------------------------

class FakeLenden {
  payments = new Map<string, LendenPayment>();
  creates = 0;
  cancels: string[] = [];
  private seq = 0;

  private make(body: CreatePaymentBody): LendenPayment {
    this.seq += 1;
    const id = `pay_${this.seq}`;
    return {
      id,
      status: "pending",
      amount: body.amount,
      fee: "0.00",
      currency: "BDT",
      description: body.description ?? "",
      externalId: body.externalId ?? null,
      metadata: body.metadata ?? null,
      checkoutUrl: `https://lenden.example.com/pay/${id}`,
      expiresAt: "2026-12-20T07:00:00.000Z",
      createdAt: "2026-12-20T06:30:00.000Z",
      paidAt: null,
      paidAmount: null,
      refundedAmount: "0.00",
      provider: null,
      trxId: null,
      payerNumber: null,
      smsConfirmed: null,
    };
  }

  lastBody: CreatePaymentBody | null = null;

  async createPayment(body: CreatePaymentBody) {
    this.lastBody = body;
    const open = [...this.payments.values()].find(
      (p) => p.externalId === body.externalId && ["pending", "review", "paid"].includes(p.status),
    );
    if (open) {
      if (open.amount !== body.amount) throw new LendenError("external_id_conflict", "different amount", 409);
      return { ...open };
    }
    this.creates += 1;
    const payment = this.make(body);
    this.payments.set(payment.id, payment);
    return { ...payment };
  }

  async getPayment(id: string) {
    const p = this.payments.get(id);
    if (!p) throw new LendenError("not_found", "No such payment.", 404);
    return { ...p };
  }

  async findPayment(externalId: string) {
    const list = [...this.payments.values()].filter((p) => p.externalId === externalId);
    if (!list.length) throw new LendenError("not_found", "No payment with this externalId.", 404);
    return { ...list[list.length - 1] };
  }

  async cancelPayment(id: string) {
    const p = this.payments.get(id);
    if (!p) throw new LendenError("not_found", "No such payment.", 404);
    if (p.status !== "pending") throw new LendenError("not_pending", "Only pending payments can be cancelled.", 409);
    p.status = "cancelled";
    this.cancels.push(id);
    return { ...p };
  }

  pay(id: string, extra: Partial<LendenPayment> = {}) {
    const p = this.payments.get(id)!;
    Object.assign(p, {
      status: "paid",
      provider: "bkash",
      trxId: "TRX0TEST01",
      payerNumber: "01X00000000",
      smsConfirmed: true,
      paidAmount: p.amount,
      ...extra,
    });
    return { ...p };
  }
}

// ---- fake Shopify Admin API ---------------------------------------------------------------------

interface FakeOrder {
  id: string;
  name: string;
  confirmationNumber: string | null;
  cancelledAt: string | null;
  paymentGatewayNames: string[];
  displayFinancialStatus: string;
  canMarkAsPaid: boolean;
  totalOutstandingSet: { shopMoney: { amount: string; currencyCode: string } };
  note: string | null;
  tags: string[];
  metafields: Record<string, string>;
  holds: string[];
  marks: number;
}

class FakeAdmin implements AdminClient {
  orders = new Map<string, FakeOrder>();
  /** Fail the next "mark as paid": before Shopify does it, or after (the answer is lost). */
  failMark: "before" | "after" | null = null;
  /** Fail the next operation with this name. */
  failNext: string | null = null;

  add(orderId: string, amount = "1250.00", gateway = DEFAULT_METHOD_NAME) {
    const order: FakeOrder = {
      id: `gid://shopify/Order/${orderId}`,
      name: `#${orderId.slice(-4)}`,
      confirmationNumber: `CODE${orderId}`,
      cancelledAt: null,
      paymentGatewayNames: [gateway],
      displayFinancialStatus: "PENDING",
      canMarkAsPaid: true,
      totalOutstandingSet: { shopMoney: { amount, currencyCode: "BDT" } },
      note: "Please call before delivery",
      tags: [],
      metafields: {},
      holds: [],
      marks: 0,
    };
    this.orders.set(order.id, order);
    return order;
  }

  async graphql(query: string, options?: { variables?: Record<string, unknown> }) {
    const v = options?.variables ?? {};
    const name = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1];
    const order = this.orders.get(String(v.id ?? (v.input as { id?: string } | undefined)?.id ?? ""));
    const ok = { userErrors: [] as { field: string[]; message: string }[] };
    let data: unknown;
    if (name === this.failNext) {
      this.failNext = null;
      throw new Error("throttled");
    }
    switch (name) {
      case "LendenOrder":
        data = { order: order ?? null };
        break;
      case "LendenBuyer":
        data = {
          order: order
            ? { email: "buyer@example.com", phone: null, billingAddress: { name: "Test Buyer", phone: "+880 1700-000000" }, shippingAddress: null }
            : null,
        };
        break;
      case "LendenOrderNote":
        data = { order: order ? { note: order.note } : null };
        break;
      case "LendenOrderUpdate":
        order!.note = (v.input as { note: string }).note;
        data = { orderUpdate: ok };
        break;
      case "LendenTagsAdd":
        for (const tag of v.tags as string[]) if (!order!.tags.includes(tag)) order!.tags.push(tag);
        data = { tagsAdd: ok };
        break;
      case "LendenMetafields":
        for (const m of v.metafields as { ownerId: string; namespace: string; key: string; value: string }[]) {
          this.orders.get(m.ownerId)!.metafields[`${m.namespace}.${m.key}`] = m.value;
        }
        data = { metafieldsSet: ok };
        break;
      case "LendenMarkAsPaid":
        if (this.failMark === "before") {
          this.failMark = null;
          throw new Error("connection reset");
        }
        if (!order!.canMarkAsPaid) {
          data = { orderMarkAsPaid: { order: null, userErrors: [{ field: ["id"], message: "Order cannot be marked as paid." }] } };
        } else {
          order!.marks += 1;
          order!.totalOutstandingSet.shopMoney.amount = "0.00";
          order!.displayFinancialStatus = "PAID";
          order!.canMarkAsPaid = false;
          data = { orderMarkAsPaid: { order: { id: order!.id, displayFinancialStatus: "PAID" }, ...ok } };
          if (this.failMark === "after") {
            this.failMark = null;
            throw new Error("connection reset");
          }
        }
        break;
      case "LendenFulfillmentOrders":
        data = { order: { fulfillmentOrders: { nodes: [{ id: `${order!.id}/fo`, supportedActions: [{ action: "HOLD" }] }] } } };
        break;
      case "LendenHold": {
        const owner = [...this.orders.values()].find((o) => `${o.id}/fo` === v.id)!;
        owner.holds.push((v.fulfillmentHold as { reasonNotes: string }).reasonNotes);
        data = { fulfillmentOrderHold: ok };
        break;
      }
      default:
        throw new Error(`unexpected GraphQL operation ${name}`);
    }
    return new Response(JSON.stringify({ data }));
  }
}

// ---- setup --------------------------------------------------------------------------------------

let lenden: FakeLenden;
let admin: FakeAdmin;
let ctx: ShopContext;

before(async () => {
  await saveSettings(SHOP, {
    serverUrl: "https://lenden.example.com",
    apiKey: "lak_test",
    webhookSecret: "whsec_test",
    methodName: DEFAULT_METHOD_NAME,
    sendCustomer: true,
  });
});

beforeEach(async () => {
  lenden = new FakeLenden();
  admin = new FakeAdmin();
  const settings = (await getSettings(SHOP))!;
  ctx = { shop: SHOP, settings, api: lenden as unknown as LendenApi, admin };
});

let nextOrder = 1000;
const newOrderId = () => String(5550000000000 + nextOrder++);
const lines = (o: FakeOrder) => (o.note ?? "").split("\n");

// ---- tests --------------------------------------------------------------------------------------

test("settings are stored encrypted", async () => {
  const row = await db.lendenSettings.findUniqueOrThrow({ where: { shop: SHOP } });
  assert.notEqual(row.apiKey, "lak_test");
  assert.ok(row.apiKey.startsWith("v1."));
  assert.equal((await getSettings(SHOP))!.apiKey, "lak_test");
});

test("an order gets one Lenden payment, a payment link and a note", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  const first = await ensurePayment(ctx, id, "test");
  assert.equal(first.kind, "pending");
  assert.equal(lenden.creates, 1);
  assert.deepEqual(lenden.lastBody?.metadata, { shop: SHOP, orderId: id, orderName: order.name, source: "shopify" });
  assert.equal(lenden.lastBody?.externalId, id);
  assert.equal(lenden.lastBody?.amount, "1250.00");
  assert.deepEqual(lenden.lastBody?.customer, { name: "Test Buyer", phone: "01700000000", email: "buyer@example.com" });
  assert.match(String(lenden.lastBody?.successUrl), /^https:\/\/app\.example\.com\/pay\/test-shop\.myshopify\.com\/\d+\/[\w-]+\?return=1$/);

  const link = order.metafields["lenden.payment_url"];
  assert.ok(link);
  const [, , , , shop, orderId, sig] = link.split("/");
  assert.equal(await verifyPayLink(decodeURIComponent(shop), orderId, sig), true);
  assert.equal(await verifyPayLink(decodeURIComponent(shop), String(Number(orderId) + 1), sig), false);
  assert.equal(lines(order)[0], "Please call before delivery");

  // Opening the link again reuses the payment and adds nothing.
  const noteBefore = order.note;
  const again = await ensurePayment(ctx, id, "test");
  assert.equal(again.kind, "pending");
  assert.equal(lenden.creates, 1);
  assert.equal(order.note, noteBefore);
});

test("a paid payment marks the order as paid once, however many webhooks come", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  const paid = lenden.pay("pay_1", { fee: "15.00", paidAmount: "1265.00" });
  assert.equal(await applyPayment(ctx, id, paid, "webhook"), true);
  assert.equal(order.marks, 1);
  assert.ok(order.tags.includes("lenden-paid"));
  assert.ok(lines(order).some((l) => l.includes("Paid with bKash. TrxID: TRX0TEST01") && l.includes("৳15.00 fee")));
  const noteAfter = order.note;

  await applyPayment(ctx, id, paid, "webhook");
  await applyPayment(ctx, id, paid, "webhook");
  assert.equal(order.marks, 1);
  assert.equal(order.note, noteAfter);
  assert.equal(order.holds.length, 0);

  // A paid order is left alone by the payment link.
  assert.equal((await ensurePayment(ctx, id, "test")).kind, "paid");
  assert.equal(lenden.creates, 1);
});

for (const when of ["before", "after"] as const) {
  test(`a failure ${when} Shopify marks the order as paid is finished by the retried webhook`, async () => {
    const id = newOrderId();
    const order = admin.add(id);
    await ensurePayment(ctx, id, "test");
    const paid = lenden.pay("pay_1");
    admin.failMark = when;
    await assert.rejects(applyPayment(ctx, id, paid, "webhook"));
    await applyPayment(ctx, id, paid, "webhook");
    await applyPayment(ctx, id, paid, "webhook");
    assert.equal(order.marks, 1);
    assert.deepEqual(order.tags, ["lenden-paid"]);
    assert.equal(lines(order).filter((l) => l.includes("Paid with bKash")).length, 1);
    assert.equal(lines(order).some((l) => l.includes("also paid this order")), false);
  });
}

test("a short SMS holds the order once per payment", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  // Smart-confirmed first, SMS not in yet.
  await applyPayment(ctx, id, lenden.pay("pay_1", { smsConfirmed: false, paidAmount: null }), "webhook");
  assert.equal(order.marks, 1);
  assert.ok(lines(order).some((l) => l.includes("Confirmed before its SMS arrived")));
  // Then the SMS shows less money: payment.paid comes again.
  const short = lenden.pay("pay_1", { smsConfirmed: true, paidAmount: "1000.00" });
  await applyPayment(ctx, id, short, "webhook");
  assert.equal(order.holds.length, 1);
  assert.match(order.holds[0], /only ৳1000\.00 of the ৳1250\.00/);
  assert.ok(order.tags.includes("lenden-check"));
  // The owner released the hold; a repeated webhook doesn't hold it again.
  await applyPayment(ctx, id, short, "webhook");
  assert.equal(order.holds.length, 1);
});

test("a payment for another amount is not marked as paid", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  // The order was edited after the payment was made.
  order.totalOutstandingSet.shopMoney.amount = "1300.00";
  await applyPayment(ctx, id, lenden.pay("pay_1"), "webhook");
  assert.equal(order.marks, 0);
  assert.equal(order.holds.length, 1);
  assert.ok(lines(order).some((l) => l.includes("৳1300.00 is due")));
  await applyPayment(ctx, id, lenden.pay("pay_1"), "webhook");
  assert.equal(order.holds.length, 1);
});

test("a changed amount closes the old payment and makes a new one", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  order.totalOutstandingSet.shopMoney.amount = "1100.00";
  const result = await ensurePayment(ctx, id, "test");
  assert.equal(result.kind, "pending");
  assert.deepEqual(lenden.cancels, ["pay_1"]);
  assert.equal(lenden.creates, 2);
  assert.equal(lenden.payments.get("pay_2")!.amount, "1100.00");
  // The old payment's "cancelled" webhook changes nothing.
  const noteBefore = order.note;
  await applyPayment(ctx, id, await lenden.getPayment("pay_1"), "webhook");
  assert.equal(order.note, noteBefore);
  assert.equal(order.tags.includes("lenden-check"), false);
  // The new one pays the order.
  await applyPayment(ctx, id, lenden.pay("pay_2"), "webhook");
  assert.equal(order.marks, 1);
});

test("a reversed payment holds the order and says so once", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  await applyPayment(ctx, id, lenden.pay("pay_1", { smsConfirmed: false, paidAmount: null }), "webhook");
  const reversed = { ...(await lenden.getPayment("pay_1")), status: "cancelled" as const };
  await applyPayment(ctx, id, reversed, "webhook");
  await applyPayment(ctx, id, reversed, "webhook");
  assert.equal(order.holds.length, 1);
  assert.equal(lines(order).filter((l) => l.includes("Lenden reversed payment pay_1")).length, 1);
});

test("expiry and cancellation of an unpaid order are noted once; the link makes a new payment", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  lenden.payments.get("pay_1")!.status = "expired";
  const expired = await lenden.getPayment("pay_1");
  await applyPayment(ctx, id, expired, "webhook");
  await applyPayment(ctx, id, expired, "webhook");
  assert.equal(lines(order).filter((l) => l.includes("expired before the buyer paid")).length, 1);
  assert.equal(order.marks, 0);

  const result = await ensurePayment(ctx, id, "test");
  assert.equal(result.kind, "pending");
  assert.equal(lenden.creates, 2);

  lenden.payments.get("pay_2")!.status = "cancelled";
  await applyPayment(ctx, id, await lenden.getPayment("pay_2"), "webhook");
  assert.ok(order.tags.includes("lenden-check"));
  assert.equal(lines(order).filter((l) => l.includes("pay_2 was cancelled")).length, 1);
});

test("refunds are noted once per amount", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  await applyPayment(ctx, id, lenden.pay("pay_1"), "webhook");
  const partly = lenden.pay("pay_1", { refundedAmount: "250.00" });
  await applyPayment(ctx, id, partly, "webhook");
  await applyPayment(ctx, id, partly, "webhook");
  const fully = { ...lenden.pay("pay_1", { refundedAmount: "1250.00" }), status: "refunded" as const };
  await applyPayment(ctx, id, fully, "webhook");
  assert.ok(order.tags.includes("lenden-refunded"));
  assert.equal(lines(order).filter((l) => l.includes("৳250.00 of Lenden payment")).length, 1);
  assert.equal(lines(order).filter((l) => l.includes("৳1250.00 of Lenden payment")).length, 1);
});

test("a second payment for a paid order asks for a refund", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  // A second payment made for the order (for example from a stale tab), then both get paid.
  const second = await lenden.createPayment({ amount: "999.00", externalId: `${id}-other` });
  await db.lendenOrder.update({
    where: { shop_orderId: { shop: SHOP, orderId: id } },
    data: { paymentIds: JSON.stringify(["pay_1", second.id]) },
  });
  await applyPayment(ctx, id, lenden.pay("pay_1"), "webhook");
  await applyPayment(ctx, id, lenden.pay(second.id), "webhook");
  await applyPayment(ctx, id, lenden.pay(second.id), "webhook");
  assert.equal(order.marks, 1);
  assert.equal(lines(order).filter((l) => l.includes(`${second.id} (TrxID TRX0TEST01) also paid this order`)).length, 1);
});

test("orders of other methods, other currencies and cancelled orders are left alone", async () => {
  const cod = newOrderId();
  admin.add(cod, "500.00", "Cash on Delivery (COD)");
  assert.equal((await ensurePayment(ctx, cod, "test")).kind, "not_lenden");

  const usd = newOrderId();
  admin.add(usd).totalOutstandingSet.shopMoney.currencyCode = "USD";
  assert.equal((await ensurePayment(ctx, usd, "test")).kind, "wrong_currency");

  const gone = newOrderId();
  admin.add(gone).cancelledAt = new Date().toISOString();
  assert.equal((await ensurePayment(ctx, gone, "test")).kind, "cancelled");

  assert.equal((await ensurePayment(ctx, newOrderId(), "test")).kind, "not_found");
  assert.equal(lenden.creates, 0);
});

test("cancelling the order in Shopify cancels its pending payment, not a paid one", async () => {
  const id = newOrderId();
  admin.add(id);
  await ensurePayment(ctx, id, "test");
  admin.orders.get(`gid://shopify/Order/${id}`)!.cancelledAt = new Date().toISOString();
  await closeStalePayment(ctx, id);
  assert.deepEqual(lenden.cancels, ["pay_1"]);
  // Again (webhook retried): nothing is open any more.
  await closeStalePayment(ctx, id);

  const paidId = newOrderId();
  admin.add(paidId);
  await ensurePayment(ctx, paidId, "test");
  await applyPayment(ctx, paidId, lenden.pay("pay_2"), "webhook");
  await closeStalePayment(ctx, paidId);
  assert.deepEqual(lenden.cancels, ["pay_1"]);
});

test("payments the order doesn't know are ignored", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  const stranger = await lenden.createPayment({ amount: "1250.00", externalId: "someone-else" });
  await applyPayment(ctx, id, lenden.pay(stranger.id), "webhook");
  assert.equal(order.marks, 0);
});

test("a failed hold still tags and notes the order, and the next webhook finishes it", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  await applyPayment(ctx, id, lenden.pay("pay_1", { smsConfirmed: false, paidAmount: null }), "webhook");
  const reversed = { ...(await lenden.getPayment("pay_1")), status: "cancelled" as const };
  admin.failNext = "LendenHold";
  await assert.rejects(applyPayment(ctx, id, reversed, "webhook"));
  assert.equal(order.holds.length, 0);
  assert.ok(order.tags.includes("lenden-check"));
  await applyPayment(ctx, id, reversed, "webhook");
  await applyPayment(ctx, id, reversed, "webhook");
  assert.equal(order.holds.length, 1);
  assert.equal(lines(order).filter((l) => l.includes("reversed payment pay_1")).length, 1);
});

test("a note Shopify refused is written by the next webhook", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  const paid = lenden.pay("pay_1");
  admin.failNext = "LendenOrderUpdate";
  await assert.rejects(applyPayment(ctx, id, paid, "webhook"));
  await applyPayment(ctx, id, paid, "webhook");
  assert.equal(order.marks, 1);
  assert.equal(lines(order).filter((l) => l.includes("Paid with bKash")).length, 1);
});

test("a refund and a reversal are noted for a payment that didn't fit the order", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  order.totalOutstandingSet.shopMoney.amount = "1300.00";
  await applyPayment(ctx, id, lenden.pay("pay_1"), "webhook");
  await applyPayment(ctx, id, { ...lenden.pay("pay_1", { refundedAmount: "1250.00" }), status: "refunded" }, "webhook");
  assert.ok(lines(order).some((l) => l.includes("৳1250.00 of Lenden payment pay_1 was refunded") && l.includes("nothing to refund in Shopify")));
  await applyPayment(ctx, id, { ...(await lenden.getPayment("pay_1")), status: "cancelled" }, "webhook");
  assert.ok(lines(order).some((l) => l.includes("its money never arrived")));
  assert.equal(order.marks, 0);
});

test("an order paid another way or edited closes its open payment; a fitting one stays", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  assert.equal(await closeStalePayment(ctx, id), true);
  assert.deepEqual(lenden.cancels, []);
  order.totalOutstandingSet.shopMoney.amount = "900.00";
  await closeStalePayment(ctx, id);
  assert.deepEqual(lenden.cancels, ["pay_1"]);
  // Its "cancelled" webhook says nothing; the link makes a payment for the new amount.
  await applyPayment(ctx, id, await lenden.getPayment("pay_1"), "webhook");
  assert.equal(order.tags.length, 0);
  await ensurePayment(ctx, id, "test");
  assert.equal(lenden.lastBody?.amount, "900.00");

  order.displayFinancialStatus = "PAID";
  order.totalOutstandingSet.shopMoney.amount = "0.00";
  await closeStalePayment(ctx, id);
  assert.deepEqual(lenden.cancels, ["pay_1", "pay_2"]);
});

test("a payment that can't be closed stays the order's payment", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  order.cancelledAt = new Date().toISOString();
  lenden.payments.get("pay_1")!.status = "review";
  await closeStalePayment(ctx, id);
  const row = await db.lendenOrder.findUniqueOrThrow({ where: { shop_orderId: { shop: SHOP, orderId: id } } });
  assert.equal(row.currentPaymentId, "pay_1");
});

test("the page blocks only look, and only for whoever knows the confirmation number", async () => {
  const id = newOrderId();
  const order = admin.add(id);
  await ensurePayment(ctx, id, "test");
  assert.equal((await orderState(ctx, id, "")).state, "none");
  assert.equal((await orderState(ctx, id, "WRONG")).state, "none");
  assert.equal((await orderState(ctx, id, `CODE${id}`)).state, "pay");
  lenden.payments.get("pay_1")!.status = "expired";
  assert.equal((await orderState(ctx, id, `CODE${id}`)).state, "pay");
  assert.equal(lenden.creates, 1);
  lenden.payments.get("pay_1")!.status = "review";
  assert.equal((await orderState(ctx, id, `CODE${id}`)).state, "review");
  // The webhook is late: the page applies the payment itself.
  lenden.pay("pay_1");
  assert.equal((await orderState(ctx, id, `CODE${id}`)).state, "paid");
  assert.equal(order.marks, 1);
});

test("renaming the payment method keeps open orders payable", async () => {
  const id = newOrderId();
  admin.add(id);
  await ensurePayment(ctx, id, "test");
  ctx = { ...ctx, settings: { ...ctx.settings, methodName: "Mobile wallets" } };
  assert.equal((await ensurePayment(ctx, id, "test")).kind, "pending");
});

test("a new server address drops the saved API key", async () => {
  const other = "other-shop.myshopify.com";
  const input = { serverUrl: "https://a.example.com", apiKey: "lak_a", webhookSecret: "", methodName: "Lenden", sendCustomer: false };
  await saveSettings(other, input);
  await saveSettings(other, { ...input, apiKey: "" });
  assert.equal((await getSettings(other))!.apiKey, "lak_a");
  await saveSettings(other, { ...input, serverUrl: "https://b.example.com", apiKey: "" });
  assert.equal((await getSettings(other))!.apiKey, "");
});
