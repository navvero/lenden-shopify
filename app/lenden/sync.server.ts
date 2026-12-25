/**
 * Keeps a Shopify order in step with its Lenden payment.
 *
 * - `ensurePayment` creates (or reuses) the order's Lenden payment; it is called when the order is
 *   made, when the buyer opens the payment link and from the thank-you / order status extensions.
 * - `applyPayment` brings the order in line with a payment as Lenden reports it. It reads only the
 *   payment's current state, so it can run any number of times: retried, late or repeated webhooks
 *   never move an order backwards or add a second note.
 */
import type { LendenOrder } from "@prisma/client";
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import { LendenApi, LendenError, type CreatePaymentBody, type LendenPayment } from "./api.server";
import { bdPhone, formatTaka, providerName, toPaisa } from "./format";
import { payLink } from "./links.server";
import { withLockWait } from "./lock.server";
import { getConfigured, isLendenGateway, type LendenSettings } from "./settings.server";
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

export const TAG_PAID = "lenden-paid";
export const TAG_CHECK = "lenden-check";
export const TAG_REFUNDED = "lenden-refunded";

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

export function lockKey(shop: string, orderId: string) {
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

async function note(ctx: ShopContext, order: ShopifyOrder, text: string) {
  try {
    await appendOrderNote(ctx.admin, order.id, `[Lenden ${stamp()} UTC] ${text}`);
  } catch (error) {
    log(ctx.shop, `order ${order.name}: adding the note failed: ${errorText(error)}`, "error");
  }
}

async function tag(ctx: ShopContext, order: ShopifyOrder, tags: string[]) {
  try {
    await addOrderTags(ctx.admin, order.id, tags);
  } catch (error) {
    log(ctx.shop, `order ${order.name}: adding tags failed: ${errorText(error)}`, "error");
  }
}

/** Hold fulfillment, tag the order for a look and leave a note. */
async function flag(ctx: ShopContext, order: ShopifyOrder, text: string) {
  let held = 0;
  try {
    held = await holdFulfillment(ctx.admin, order.id, text);
  } catch (error) {
    log(ctx.shop, `order ${order.name}: holding fulfillment failed: ${errorText(error)}`, "error");
  }
  await tag(ctx, order, [TAG_CHECK]);
  await note(ctx, order, held ? `${text} Fulfillment is on hold.` : text);
}

export function errorText(error: unknown) {
  if (error instanceof LendenError) return `${error.code}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

async function loadRecord(shop: string, order: ShopifyOrder) {
  return db.lendenOrder.upsert({
    where: { shop_orderId: { shop, orderId: order.orderId } },
    update: {},
    create: { shop, orderId: order.orderId, orderName: order.name },
  });
}

/** Mark something as done once; false if it was done already. */
async function once(record: LendenOrder, marker: string) {
  const fresh = await db.lendenOrder.findUniqueOrThrow({ where: { id: record.id } });
  const done = parseList(fresh.done);
  if (done.includes(marker)) return false;
  done.push(marker);
  await db.lendenOrder.update({ where: { id: record.id }, data: { done: JSON.stringify(done.slice(-200)) } });
  record.done = JSON.stringify(done);
  return true;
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

function orderIsPaid(order: ShopifyOrder) {
  const outstanding = toPaisa(order.outstanding.amount) ?? 0;
  return outstanding <= 0 || PAID_STATUSES.has(order.displayFinancialStatus ?? "");
}

export type EnsureResult =
  | { kind: "not_configured" }
  | { kind: "not_found" }
  | { kind: "not_lenden" }
  | { kind: "wrong_currency"; currency: string }
  | { kind: "cancelled"; statusUrl: string }
  | { kind: "paid"; statusUrl: string }
  | { kind: "pending" | "review"; checkoutUrl: string; statusUrl: string }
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
  if (!isLendenGateway(order.paymentGatewayNames, ctx.settings.methodName)) return { kind: "not_lenden" };
  if (order.outstanding.currencyCode !== "BDT") return { kind: "wrong_currency", currency: order.outstanding.currencyCode };
  if (order.cancelledAt) return { kind: "cancelled", statusUrl: order.statusPageUrl };
  if (orderIsPaid(order)) return { kind: "paid", statusUrl: order.statusPageUrl };

  const record = await loadRecord(ctx.shop, order);
  const externalId = order.orderId;
  const body = await paymentBody(ctx, order);

  let payment: LendenPayment;
  try {
    try {
      payment = await ctx.api.createPayment(body);
    } catch (error) {
      if (!(error instanceof LendenError) || error.code !== "external_id_conflict") throw error;
      // The amount due changed since the last try (the order was edited): close the old payment, make a new one.
      payment = await replacePayment(ctx, order, record, body, externalId);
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
      await note(ctx, order, `Payment link for the buyer: ${link}`);
    }
  }

  if (payment.status === "paid" || payment.status === "refunded") {
    await applyLocked(ctx, record, order, payment, source);
    return { kind: "paid", statusUrl: order.statusPageUrl };
  }
  if (payment.status === "pending" || payment.status === "review") {
    if (isNew && payment.status === "pending") {
      await note(ctx, order, `Lenden payment ${payment.id} started for ৳${payment.amount}; waiting for the buyer to pay.`);
    }
    return { kind: payment.status, checkoutUrl: payment.checkoutUrl, statusUrl: order.statusPageUrl };
  }
  return { kind: "error", message: "The payment could not be started. Please try again in a moment." };
}

async function paymentBody(ctx: ShopContext, order: ShopifyOrder): Promise<CreatePaymentBody> {
  const link = await payLink(ctx.shop, order.orderId);
  // The buyer comes back through the app, which checks the payment at once, then goes on to the order status page.
  const back = link ? `${link}?return=1` : order.statusPageUrl;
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
    if (contact.email && contact.email.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email)) {
      customer.email = contact.email;
    }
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
  externalId: string,
): Promise<LendenPayment> {
  const existing = await ctx.api.findPayment(externalId);
  if (existing.status === "expired" || existing.status === "cancelled") {
    // Already closed: nothing to cancel.
    return ctx.api.createPayment(body);
  }
  if (existing.status !== "pending") {
    // Paid, refunded or being checked: hand it back as it is; the caller deals with it.
    return existing;
  }
  const ids = paymentIdsOf(record);
  if (!ids.includes(existing.id)) ids.push(existing.id);
  // Nothing is current while the old payment closes, so its "cancelled" webhook changes nothing.
  const updated = await db.lendenOrder.update({
    where: { id: record.id },
    data: { paymentIds: JSON.stringify(ids), currentPaymentId: "" },
  });
  Object.assign(record, updated);
  await ctx.api.cancelPayment(existing.id);
  await note(ctx, order, `The amount due changed: Lenden payment ${existing.id} was closed and a new one made.`);
  return ctx.api.createPayment(body);
}

/**
 * Apply a payment (as just read from Lenden) to its order, under the order's lock.
 * Returns false when another request holds the lock.
 */
export async function applyPayment(ctx: ShopContext, orderId: string, payment: LendenPayment, source: string) {
  const result = await withLockWait(
    lockKey(ctx.shop, orderId),
    async () => {
      const record = await db.lendenOrder.findUnique({ where: { shop_orderId: { shop: ctx.shop, orderId } } });
      if (!record || !paymentIdsOf(record).includes(payment.id)) return;
      const order = await fetchOrder(ctx.admin, orderId);
      if (!order) return;
      await applyLocked(ctx, record, order, payment, source);
    },
    2_000,
  );
  return result.ok;
}

async function applyLocked(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment, source: string) {
  if (!paymentIdsOf(record).includes(payment.id)) return;
  const isCurrent = record.currentPaymentId === payment.id;
  const paidBy = record.paidPaymentId === payment.id;
  // A closed payment only notes an order that still waits for Lenden, not one switched to another method.
  const usesLenden = isLendenGateway(order.paymentGatewayNames, ctx.settings.methodName);

  switch (payment.status) {
    case "paid":
      await markPaid(ctx, record, order, payment);
      await noteRefund(ctx, record, order, payment);
      break;

    case "refunded":
      await noteRefund(ctx, record, order, payment);
      break;

    case "expired":
      if (isCurrent && usesLenden && !orderIsPaid(order) && !order.cancelledAt && (await once(record, `expired:${payment.id}`))) {
        await note(
          ctx,
          order,
          `Lenden payment ${payment.id} expired before the buyer paid. The buyer can still pay from the order status page or the payment link; a new payment is made then.`,
        );
      }
      break;

    case "cancelled":
      if (!isCurrent) break;
      if (paidBy) {
        // The owner reversed a payment that was confirmed before its SMS came, and the money never arrived.
        if (await once(record, `reversed:${payment.id}`)) {
          await flag(
            ctx,
            order,
            `Lenden reversed payment ${payment.id}: the money never arrived, although the order was marked as paid. Do not ship until it is sorted out.`,
          );
        }
      } else if (usesLenden && !orderIsPaid(order) && (await once(record, `cancelled:${payment.id}`))) {
        await tag(ctx, order, [TAG_CHECK]);
        await note(ctx, order, `Lenden payment ${payment.id} was cancelled. Cancel the order if it won't be paid.`);
      }
      break;
  }

  log(ctx.shop, `order ${order.name}: payment ${payment.id} is ${payment.status} (${source}).`);
}

async function markPaid(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  const due = toPaisa(order.outstanding.amount) ?? 0;
  const amount = toPaisa(payment.amount) ?? -1;

  if (record.paidPaymentId === payment.id) {
    // Marked as paid for this payment already. Finish the job if Shopify didn't record it, then
    // check its SMS, which may have arrived since and shown less money.
    if (!orderIsPaid(order) && order.canMarkAsPaid && due === amount) {
      await markOrderAsPaid(ctx.admin, order.id);
    }
    await holdIfShort(ctx, record, order, payment);
    return;
  }

  if (orderIsPaid(order)) {
    if (await once(record, `extra:${payment.id}`)) {
      await tag(ctx, order, [TAG_CHECK]);
      await note(
        ctx,
        order,
        `Lenden payment ${payment.id} (TrxID ${payment.trxId || "—"}) also paid this order, which was already paid. Refund it in Lenden.`,
      );
    }
    return;
  }

  if (due !== amount) {
    if (await once(record, `mismatch:${payment.id}`)) {
      await flag(
        ctx,
        order,
        `Lenden payment ${payment.id} paid ৳${payment.amount}, but ৳${formatTaka(due)} is due on the order, so it was not marked as paid. Check it before shipping.`,
      );
    }
    return;
  }

  if (!order.canMarkAsPaid) {
    if (await once(record, `cannot:${payment.id}`)) {
      await flag(ctx, order, `Lenden payment ${payment.id} is paid, but Shopify doesn't allow marking this order as paid. Check it.`);
    }
    return;
  }

  // Remember first: if anything below fails, the retried webhook finishes the job instead of
  // seeing a paid order and calling the payment a second one.
  const updated = await db.lendenOrder.update({
    where: { id: record.id },
    data: { paidPaymentId: payment.id, currentPaymentId: payment.id },
  });
  Object.assign(record, updated);
  try {
    await markOrderAsPaid(ctx.admin, order.id);
  } catch (error) {
    await db.lendenOrder.update({ where: { id: record.id }, data: { paidPaymentId: null } });
    record.paidPaymentId = null;
    throw error;
  }

  let text = `Paid with ${providerName(payment.provider)}. TrxID: ${payment.trxId || "—"}. Lenden payment: ${payment.id}.`;
  if (payment.payerNumber) text += ` Payer number: ${payment.payerNumber}.`;
  if ((toPaisa(payment.fee) ?? 0) > 0) text += ` The buyer also paid a ৳${payment.fee} fee.`;
  if (payment.smsConfirmed === false) {
    text += " Confirmed before its SMS arrived; Lenden can still reverse it if the money never comes.";
  }
  await tag(ctx, order, [TAG_PAID]);
  await note(ctx, order, text);
  // The order is paid now; holdIfShort looks only at the payment.
  await holdIfShort(ctx, record, order, payment);
}

/** Hold the order (once per payment) when Lenden's SMS shows less money than the payment asked for. */
async function holdIfShort(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  const paid = toPaisa(payment.paidAmount);
  if (paid === null) return;
  const asked = (toPaisa(payment.amount) ?? 0) + (toPaisa(payment.fee) ?? 0);
  if (paid >= asked) return;
  // Once per payment: an owner who checked it and released the order isn't overruled by a later webhook.
  if (!(await once(record, `short:${payment.id}`))) return;
  await flag(ctx, order, `Lenden's SMS shows only ৳${formatTaka(paid)} arrived of ৳${formatTaka(asked)} asked. Check before shipping.`);
}

/** Note money refunded in Lenden (once per refunded amount). */
async function noteRefund(ctx: ShopContext, record: LendenOrder, order: ShopifyOrder, payment: LendenPayment) {
  if (record.paidPaymentId !== payment.id) return;
  const refunded = toPaisa(payment.refundedAmount) ?? 0;
  if (refunded <= 0) return;
  if (!(await once(record, `refunded:${payment.id}:${refunded}`))) return;
  await tag(ctx, order, [TAG_REFUNDED]);
  await note(
    ctx,
    order,
    `৳${formatTaka(refunded)} of Lenden payment ${payment.id} was refunded in Lenden. Record the refund in Shopify (Refund, without restocking unless you want to) so the order shows it.`,
  );
}

/** The order was cancelled in Shopify: close its pending Lenden payment. */
export async function cancelForCancelledOrder(ctx: ShopContext, orderId: string) {
  const record = await db.lendenOrder.findUnique({ where: { shop_orderId: { shop: ctx.shop, orderId } } });
  if (!record || !record.currentPaymentId || record.paidPaymentId === record.currentPaymentId) return;
  try {
    await ctx.api.cancelPayment(record.currentPaymentId);
    log(ctx.shop, `order ${record.orderName}: payment ${record.currentPaymentId} cancelled with the order.`);
  } catch (error) {
    if (error instanceof LendenError && error.code === "not_pending") return;
    log(ctx.shop, `order ${record.orderName}: cancelling payment ${record.currentPaymentId} failed: ${errorText(error)}`, "error");
    throw error;
  }
}

/** Check the order's current payment with Lenden (short timeout: a buyer is waiting) and apply it. */
export async function refreshCurrentPayment(ctx: ShopContext, orderId: string, source: string) {
  const record = await db.lendenOrder.findUnique({ where: { shop_orderId: { shop: ctx.shop, orderId } } });
  if (!record?.currentPaymentId) return;
  try {
    const payment = await ctx.api.getPayment(record.currentPaymentId, 5_000);
    await applyPayment(ctx, orderId, payment, source);
  } catch (error) {
    log(ctx.shop, `order ${record.orderName}: checking payment ${record.currentPaymentId} failed: ${errorText(error)}`, "warn");
  }
}
