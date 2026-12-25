/**
 * Keeps a Shopify order in step with its Lenden payment.
 *
 * - `ensurePayment` creates (or reuses) the order's Lenden payment; it is called when the order is
 *   made and when the buyer opens the payment link.
 * - `closeStalePayment` closes the open payment of an order that was cancelled, paid another way or edited.
 * - `applyPayment` brings the order in line with a payment as Lenden reports it. It reads only the
 *   payment's current state, so it can run any number of times: retried, late or repeated webhooks
 *   never move an order backwards or add a second note.
 */
import type { LendenOrder } from "@prisma/client";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { LendenApi, LendenError, type CreatePaymentBody, type LendenPayment } from "./api.server";
import { bdPhone, formatTaka, lendenEmail, providerName, toPaisa } from "./format";
import { payLink } from "./links.server";
import { withLockWait } from "./lock.server";
import { getConfigured, type LendenSettings } from "./settings.server";
import {
  addOrderTags,
  appendOrderNote,
  fetchBuyerContact,
  fetchOrder,
  holdFulfillment,
  markOrderAsPaid,
  setPaymentUrlMetafield,
  type AdminClient,
  type ShopifyOrder,
} from "./shopify-orders.server";
import { isLendenGateway } from "./validate";

const TAG_PAID = "lenden-paid";
const TAG_CHECK = "lenden-check";
const TAG_REFUNDED = "lenden-refunded";

export interface ShopContext {
  shop: string;
  settings: LendenSettings;
  api: LendenApi;
  admin: AdminClient;
}

export function log(shop: string, message: string, level: "info" | "warn" | "error" = "info") {
  const line = `[lenden] ${shop}: ${message}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

/** Settings, Lenden client and Admin API client for a shop, or null when it isn't set up. */
export async function shopContext(shop: string): Promise<ShopContext | null> {
  const configured = await getConfigured(shop);
  if (!configured) return null;
  try {
    const { admin } = await unauthenticated.admin(shop);
    return { shop, settings: configured.settings, api: configured.api, admin: admin as unknown as AdminClient };
  } catch (error) {
    log(shop, `no offline session: ${error instanceof Error ? error.message : String(error)}`, "error");
    return null;
  }
}

function lockKey(shop: string, orderId: string) {
  return `${shop}:${orderId}`;
}

function parseList(value: string): string[] {
  try {
    const list = JSON.parse(value);
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
}

export function paymentIdsOf(record: Pick<LendenOrder, "paymentIds">) {
  return parseList(record.paymentIds);
}

function stamp() {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

async function addNote(ctx: ShopContext, order: ShopifyOrder, text: string) {
  await appendOrderNote(ctx.admin, order.id, `[Lenden ${stamp()} UTC] ${text}`);
}

/** A note that is only good to have: a failure is logged and nothing else waits for it. */
async function tryNote(ctx: ShopContext, order: ShopifyOrder, text: string) {
  try {
    await addNote(ctx, order, text);
  } catch (error) {
    log(ctx.shop, `order ${order.name}: adding the note failed: ${errorText(error)}`, "error");
  }
}

/**
 * Tag the order and leave a note, once per marker. The marker is saved last: when Shopify fails,
 * the error reaches the webhook, Lenden sends the event again and the step is repeated.
 */
async function noteOnce(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, marker: string, text: string, tags: string[] = []) {
  if (isDone(record, marker)) return;
  if (tags.length) await addOrderTags(ctx.admin, order.id, tags);
  await addNote(ctx, order, text);
  await setDone(record, marker);
}

/**
 * Hold fulfillment, tag the order for a look and leave a note, once per marker. Each part is tried
 * even if another fails, so a refused hold still leaves the tag and the note; the failure is then
 * thrown so the event comes again and the hold is retried.
 */
async function flagOnce(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, marker: string, text: string) {
  if (isDone(record, marker)) return;
  let held = 0;
  let failure: unknown;
  try {
    held = await holdFulfillment(ctx.admin, order.id, text);
  } catch (error) {
    failure = error;
    log(ctx.shop, `order ${order.name}: holding fulfillment failed: ${errorText(error)}`, "error");
  }
  const hold = failure ? " Putting fulfillment on hold failed; hold it yourself." : held ? " Fulfillment is on hold." : "";
  await noteOnce(ctx, record, order, `${marker}:note`, `${text}${hold}`, [TAG_CHECK]);
  if (failure) throw failure;
  await setDone(record, marker);
}

export function errorText(error: unknown) {
  if (error instanceof LendenError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

async function loadRecord(shop: string, order: ShopifyOrder, gateway: string) {
  return db.lendenOrder.upsert({
    where: { shop_orderId: { shop, orderId: order.orderId } },
    update: {},
    create: { shop, orderId: order.orderId, orderName: order.name, gateway },
  });
}

/** The order still uses the watched payment method, by its name now or when the order was placed. */
function usesLenden(ctx: ShopContext, order: ShopifyOrder, record: LendenOrder | null) {
  return (
    isLendenGateway(order.paymentGatewayNames, ctx.settings.methodName) ||
    isLendenGateway(order.paymentGatewayNames, record?.gateway ?? "")
  );
}

/** The order was placed with the watched payment method (now or under its earlier name). */
export async function takesLenden(ctx: ShopContext, order: ShopifyOrder) {
  return usesLenden(ctx, order, await findRecord(ctx.shop, order.orderId));
}

function isDone(record: LendenOrder, marker: string) {
  return parseList(record.done).includes(marker);
}

/** Remember that something was done for the order (the order's lock is held, so nothing else writes the list). */
async function setDone(record: LendenOrder, marker: string) {
  if (isDone(record, marker)) return;
  const done = JSON.stringify([...parseList(record.done), marker]);
  await db.lendenOrder.update({ where: { id: record.id }, data: { done } });
  record.done = done;
}

function findRecord(shop: string, orderId: string) {
  return db.lendenOrder.findUnique({ where: { shop_orderId: { shop, orderId } } });
}

async function remember(record: LendenOrder, paymentId: string) {
  const ids = paymentIdsOf(record);
  if (!ids.includes(paymentId)) ids.push(paymentId);
  const updated = await db.lendenOrder.update({
    where: { id: record.id },
    data: { paymentIds: JSON.stringify(ids), currentPaymentId: paymentId },
  });
  Object.assign(record, updated);
}

const PAID_STATUSES = new Set(["PAID", "PARTIALLY_REFUNDED", "REFUNDED"]);

export function orderIsPaid(order: ShopifyOrder) {
  const outstanding = toPaisa(order.outstanding.amount) ?? 0;
  return outstanding <= 0 || PAID_STATUSES.has(order.displayFinancialStatus ?? "");
}

type EnsureResult =
  | { kind: "not_found" }
  | { kind: "not_lenden" }
  | { kind: "wrong_currency" }
  | { kind: "cancelled" }
  | { kind: "paid" }
  | { kind: "pending" | "review"; checkoutUrl: string }
  | { kind: "busy" }
  | { kind: "error"; message: string };

/**
 * Make sure the order has an open Lenden payment for its outstanding amount and say where the
 * buyer should go. Also applies the payment when Lenden already has it paid.
 */
export async function ensurePayment(ctx: ShopContext, orderId: string, source: string): Promise<EnsureResult> {
  const result = await withLockWait(lockKey(ctx.shop, orderId), () => ensureLocked(ctx, orderId, source));
  return result.ok ? result.value : { kind: "busy" };
}

async function ensureLocked(ctx: ShopContext, orderId: string, source: string): Promise<EnsureResult> {
  const order = await fetchOrder(ctx.admin, orderId);
  if (!order) return { kind: "not_found" };
  if (!(await takesLenden(ctx, order))) return { kind: "not_lenden" };
  if (order.outstanding.currencyCode !== "BDT") return { kind: "wrong_currency" };
  if (order.cancelledAt) return { kind: "cancelled" };
  if (orderIsPaid(order)) return { kind: "paid" };

  const record = await loadRecord(ctx.shop, order, ctx.settings.methodName);
  const body = await paymentBody(ctx, order);

  let payment: LendenPayment;
  try {
    try {
      payment = await ctx.api.createPayment(body);
    } catch (error) {
      if (!(error instanceof LendenError) || error.code !== "external_id_conflict") throw error;
      // The amount due changed since the last try (the order was edited): close the old payment, make a new one.
      payment = await replacePayment(ctx, order, record, body);
    }
  } catch (error) {
    log(ctx.shop, `order ${order.name}: creating the payment failed (${source}): ${errorText(error)}`, "error");
    return { kind: "error", message: "The payment could not be started. Please try again in a moment." };
  }

  const isNew = !paymentIdsOf(record).includes(payment.id);
  const firstPayment = paymentIdsOf(record).length === 0;
  await remember(record, payment.id);
  log(ctx.shop, `order ${order.name}: payment ${payment.id} (${payment.status}, ${source}).`);

  if (firstPayment) {
    const link = await payLink(ctx.shop, order.orderId);
    if (link) {
      try {
        await setPaymentUrlMetafield(ctx.admin, order.id, link);
      } catch (error) {
        log(ctx.shop, `order ${order.name}: saving the payment link failed: ${errorText(error)}`, "error");
      }
      await tryNote(ctx, order, `Payment link for the buyer: ${link}`);
    }
  }

  if (payment.status === "paid" || payment.status === "refunded") {
    try {
      await applyLocked(ctx, record, order, payment, source);
    } catch (error) {
      // The buyer has paid either way; the webhook brings the order in line.
      log(ctx.shop, `order ${order.name}: applying payment ${payment.id} failed (${source}): ${errorText(error)}`, "error");
    }
    return { kind: "paid" };
  }
  if (payment.status === "pending" || payment.status === "review") {
    if (isNew && payment.status === "pending") {
      await tryNote(ctx, order, `Lenden payment ${payment.id} started for ৳${payment.amount}; waiting for the buyer to pay.`);
    }
    return { kind: payment.status, checkoutUrl: payment.checkoutUrl };
  }
  return { kind: "error", message: "The payment could not be started. Please try again in a moment." };
}

async function paymentBody(ctx: ShopContext, order: ShopifyOrder): Promise<CreatePaymentBody> {
  const link = await payLink(ctx.shop, order.orderId);
  // The buyer comes back through the app, which checks the payment at once, then goes on to the order status page.
  const back = link ? `${link}?return=1` : undefined;
  const body: CreatePaymentBody = {
    amount: formatTaka(toPaisa(order.outstanding.amount) ?? 0),
    description: `Order ${order.name}`.slice(0, 200),
    externalId: order.orderId,
    metadata: { shop: ctx.shop, orderId: order.orderId, orderName: order.name, source: "shopify" },
    successUrl: back,
    cancelUrl: back,
  };
  if (ctx.settings.sendCustomer) {
    const contact = await fetchBuyerContact(ctx.admin, order.orderId);
    const customer: CreatePaymentBody["customer"] = {};
    if (contact.name?.trim()) customer.name = contact.name.trim().slice(0, 80);
    const phone = bdPhone(contact.phone);
    if (phone) customer.phone = phone;
    const email = lendenEmail(contact.email);
    if (email) customer.email = email;
    if (Object.keys(customer).length) body.customer = customer;
  }
  return body;
}

/** The order's open payment has another amount: if it is still pending, cancel it and start again. */
async function replacePayment(
  ctx: ShopContext,
  order: ShopifyOrder,
  record: LendenOrder,
  body: CreatePaymentBody,
): Promise<LendenPayment> {
  const existing = await ctx.api.findPayment(order.orderId);
  if (existing.status === "expired" || existing.status === "cancelled") {
    // Already closed: nothing to cancel.
    return ctx.api.createPayment(body);
  }
  if (existing.status !== "pending") {
    // Paid, refunded or being checked: hand it back as it is; the caller deals with it.
    return existing;
  }
  if (!paymentIdsOf(record).includes(existing.id)) await remember(record, existing.id);
  await closeQuietly(ctx, record, existing.id);
  await tryNote(ctx, order, `The amount due changed: Lenden payment ${existing.id} was closed and a new one is made.`);
  return ctx.api.createPayment(body);
}

/** Cancel a payment without its "cancelled" webhook saying anything on the order: nothing is current meanwhile. */
async function closeQuietly(ctx: ShopContext, record: LendenOrder, paymentId: string) {
  await setCurrent(record, "");
  try {
    await ctx.api.cancelPayment(paymentId);
  } catch (error) {
    // Still open: it stays the order's payment.
    await setCurrent(record, paymentId);
    throw error;
  }
}

async function setCurrent(record: LendenOrder, currentPaymentId: string) {
  await db.lendenOrder.update({ where: { id: record.id }, data: { currentPaymentId } });
  record.currentPaymentId = currentPaymentId;
}

/**
 * Apply a payment (as just read from Lenden) to its order, under the order's lock.
 * Returns false when another request holds the lock.
 */
export async function applyPayment(ctx: ShopContext, orderId: string, payment: LendenPayment, source: string) {
  const result = await withLockWait(
    lockKey(ctx.shop, orderId),
    async () => {
      const record = await findRecord(ctx.shop, orderId);
      if (!record || !paymentIdsOf(record).includes(payment.id)) return;
      const order = await fetchOrder(ctx.admin, orderId);
      if (!order) {
        // Deleted, or older than the 60 days Shopify lets the app read.
        log(ctx.shop, `order ${record.orderName}: payment ${payment.id} is ${payment.status}, but Shopify doesn't return the order any more.`, "warn");
        return;
      }
      await applyLocked(ctx, record, order, payment, source);
    },
    2_000,
  );
  return result.ok;
}

async function applyLocked(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment, source: string) {
  if (!paymentIdsOf(record).includes(payment.id)) return;
  // A closed payment only notes an order that still waits for Lenden, not one switched to another method.
  const waits =
    record.currentPaymentId === payment.id && usesLenden(ctx, order, record) && !orderIsPaid(order) && !order.cancelledAt;

  switch (payment.status) {
    case "paid":
      await markPaid(ctx, record, order, payment);
      await noteRefund(ctx, record, order, payment);
      break;

    case "refunded":
      await noteRefund(ctx, record, order, payment);
      break;

    case "expired":
      if (waits) {
        await noteOnce(
          ctx,
          record,
          order,
          `expired:${payment.id}`,
          `Lenden payment ${payment.id} expired before the buyer paid. The buyer can still pay from the order status page or the payment link; a new payment is made then.`,
        );
      }
      break;

    case "cancelled":
      if (record.paidPaymentId === payment.id) {
        // The owner reversed a payment that was confirmed before its SMS came, and the money never arrived.
        await flagOnce(
          ctx,
          record,
          order,
          `reversed:${payment.id}`,
          `Lenden reversed payment ${payment.id}: the money never arrived, although the order was marked as paid. Do not ship until it is sorted out.`,
        );
      } else if (["mismatch", "cannot", "extra"].some((what) => record.done.includes(`"${what}:${payment.id}`))) {
        await noteOnce(
          ctx,
          record,
          order,
          `reversed:${payment.id}`,
          `Lenden reversed payment ${payment.id}: its money never arrived, so there is nothing to refund for it.`,
          [TAG_CHECK],
        );
      } else if (waits) {
        await noteOnce(
          ctx,
          record,
          order,
          `cancelled:${payment.id}`,
          `Lenden payment ${payment.id} was cancelled. Cancel the order if it won't be paid.`,
          [TAG_CHECK],
        );
      }
      break;
  }

  log(ctx.shop, `order ${order.name}: payment ${payment.id} is ${payment.status} (${source}).`);
}

async function markPaid(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  if (orderIsPaid(order)) {
    if (record.paidPaymentId !== payment.id) {
      await noteOnce(
        ctx,
        record,
        order,
        `extra:${payment.id}`,
        `Lenden payment ${payment.id}${payment.trxId ? ` (TrxID ${payment.trxId})` : ""} also paid this order, which was already paid. Refund it in Lenden.`,
        [TAG_CHECK],
      );
      return;
    }
  } else if (!isDone(record, `paid:${payment.id}`)) {
    const due = toPaisa(order.outstanding.amount) ?? 0;
    if (due !== toPaisa(payment.amount)) {
      await flagOnce(
        ctx,
        record,
        order,
        `mismatch:${payment.id}`,
        `Lenden payment ${payment.id} paid ৳${payment.amount}, but ৳${formatTaka(due)} is due on the order, so it was not marked as paid. Check it before shipping.`,
      );
      return;
    }
    if (!order.canMarkAsPaid) {
      await flagOnce(
        ctx,
        record,
        order,
        `cannot:${payment.id}`,
        `Lenden payment ${payment.id} is paid, but Shopify doesn't allow marking this order as paid. Check it.`,
      );
      return;
    }
    // Remember first: if the answer from Shopify gets lost, the retried webhook finds a paid order
    // and knows this payment paid it, instead of calling it a second one.
    const updated = await db.lendenOrder.update({
      where: { id: record.id },
      data: { paidPaymentId: payment.id, currentPaymentId: payment.id },
    });
    Object.assign(record, updated);
    await markOrderAsPaid(ctx.admin, order.id);
  }

  let text = payment.provider ? `Paid with ${providerName(payment.provider)}.` : "Paid in Lenden.";
  if (payment.trxId) text += ` TrxID: ${payment.trxId}.`;
  text += ` Lenden payment: ${payment.id}.`;
  if (payment.payerNumber) text += ` Payer number: ${payment.payerNumber}.`;
  if ((toPaisa(payment.fee) ?? 0) > 0) text += ` The buyer also paid a ৳${payment.fee} fee.`;
  if (payment.smsConfirmed === false) {
    text += " Confirmed before its SMS arrived; Lenden can still reverse it if the money never comes.";
  }
  await noteOnce(ctx, record, order, `paid:${payment.id}`, text, [TAG_PAID]);
  // Checked every time: the SMS may arrive after the order was marked as paid, and show less money.
  await holdIfShort(ctx, record, order, payment);
}

/** Hold the order when Lenden recorded less money than the payment asked for. */
async function holdIfShort(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  const paid = toPaisa(payment.paidAmount);
  if (paid === null) return;
  const asked = (toPaisa(payment.amount) ?? 0) + (toPaisa(payment.fee) ?? 0);
  if (paid >= asked) return;
  // Once per payment: an owner who checked it and released the order isn't overruled by a later webhook.
  await flagOnce(
    ctx,
    record,
    order,
    `short:${payment.id}`,
    `Lenden recorded only ৳${formatTaka(paid)} of the ৳${formatTaka(asked)} asked. Check before shipping.`,
  );
}

/** Note money refunded in Lenden (once per refunded amount). */
async function noteRefund(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  const refunded = toPaisa(payment.refundedAmount) ?? 0;
  if (refunded <= 0) return;
  const next =
    record.paidPaymentId === payment.id
      ? "Record the refund in Shopify (Refund, without restocking unless you want to) so the order shows it."
      : "The order was not marked as paid for this payment, so there is nothing to refund in Shopify.";
  await noteOnce(
    ctx,
    record,
    order,
    `refunded:${payment.id}:${refunded}`,
    `৳${formatTaka(refunded)} of Lenden payment ${payment.id} was refunded in Lenden. ${next}`,
    [TAG_REFUNDED],
  );
}

/**
 * The order was cancelled, paid or edited in Shopify: close its open Lenden payment when it no longer
 * fits, so the buyer can't pay a cancelled order, pay twice or pay an old amount. The payment link
 * makes a new payment if one is still due. Returns false when another request holds the lock.
 */
export async function closeStalePayment(ctx: ShopContext, orderId: string) {
  const result = await withLockWait(lockKey(ctx.shop, orderId), async () => {
    const record = await findRecord(ctx.shop, orderId);
    if (!record?.currentPaymentId || record.paidPaymentId === record.currentPaymentId) return;
    const order = await fetchOrder(ctx.admin, orderId);
    const paymentId = record.currentPaymentId;
    if (order && !order.cancelledAt && !orderIsPaid(order)) {
      const payment = await ctx.api.getPayment(paymentId);
      if (toPaisa(payment.amount) === toPaisa(order.outstanding.amount)) return;
    }
    try {
      await closeQuietly(ctx, record, paymentId);
      log(ctx.shop, `order ${record.orderName}: payment ${paymentId} closed after a change in Shopify.`);
    } catch (error) {
      // Paid, being checked or closed already: its webhook says what to do.
      if (error instanceof LendenError && error.code === "not_pending") return;
      throw error;
    }
  });
  return result.ok;
}

/** Check the order's current payment with Lenden (short timeout: a buyer is waiting) and apply it; null when there is none or Lenden doesn't answer. */
export async function refreshCurrentPayment(ctx: ShopContext, orderId: string, source: string) {
  const record = await findRecord(ctx.shop, orderId);
  if (!record?.currentPaymentId) return null;
  try {
    const payment = await ctx.api.getPayment(record.currentPaymentId, 5_000);
    if (payment.status !== "pending" && payment.status !== "review") await applyPayment(ctx, orderId, payment, source);
    return payment;
  } catch (error) {
    log(ctx.shop, `order ${record.orderName}: checking payment ${record.currentPaymentId} failed: ${errorText(error)}`, "warn");
    return null;
  }
}
