import type { ActionFunctionArgs } from "react-router";
import { numericId, shopDomain } from "../lenden/format";
import { getSettings } from "../lenden/settings.server";
import { verifyLendenSignature } from "../lenden/signature.server";
import { applyPayment, errorText, log, paymentIdsOf, shopContext } from "../lenden/sync.server";
import db from "../db.server";

/**
 * Lenden webhooks: POST /webhooks/lenden?shop=<shop>.myshopify.com
 *
 * Checks the signature with the shop's webhook secret, then reads the payment fresh from Lenden
 * and applies it to its order. Reading it fresh (instead of trusting the event body) keeps
 * retried or late events from moving an order backwards, so every event can be handled any
 * number of times. 2xx means done; anything else makes Lenden try again later.
 */
function reply(status: number, result: string) {
  return Response.json({ result }, { status });
}

export const loader = () => reply(405, "method_not_allowed");

export const action = async ({ request }: ActionFunctionArgs) => {
  if (request.method !== "POST") return reply(405, "method_not_allowed");
  const shop = shopDomain(new URL(request.url).searchParams.get("shop"));
  if (!shop) return reply(400, "unknown_shop");

  const body = await request.text();
  if (body.length > 256 * 1024) return reply(413, "body_too_large");
  const secret = (await getSettings(shop))?.webhookSecret;
  if (!secret) return reply(503, "not_configured");

  const now = Math.floor(Date.now() / 1000);
  if (!verifyLendenSignature(body, request.headers.get("x-lenden-signature"), secret, now)) {
    log(shop, "webhook with a missing, wrong or old signature refused.", "warn");
    return reply(401, "invalid_signature");
  }

  let event: { event?: string; data?: { payment?: { id?: string; externalId?: string; metadata?: Record<string, unknown> } } };
  try {
    event = JSON.parse(body);
  } catch {
    return reply(400, "invalid_json");
  }
  const type = String(event.event ?? "");
  if (type === "ping") {
    log(shop, "webhook ping received.");
    return reply(200, "pong");
  }

  const payment = event.data?.payment;
  const paymentId = typeof payment?.id === "string" ? payment.id : "";
  const metadata = payment?.metadata ?? {};
  // Payments of another shop sharing the Lenden app aren't ours.
  if (metadata.shop !== undefined && metadata.shop !== shop) return reply(200, "ignored");
  const orderId = numericId(metadata.orderId as string | number | undefined) ?? numericId(payment?.externalId);
  const record = orderId
    ? await db.lendenOrder.findUnique({ where: { shop_orderId: { shop, orderId } } })
    : null;
  if (!paymentId || !orderId || !record || !paymentIdsOf(record).includes(paymentId)) {
    log(shop, `webhook ${type} for payment ${paymentId || "?"} ignored: no matching order.`);
    return reply(200, "ignored");
  }

  const ctx = await shopContext(shop);
  if (!ctx) return reply(503, "not_configured");
  let fresh;
  try {
    // Lenden waits 10 seconds for the answer, so don't spend them all here.
    fresh = await ctx.api.getPayment(paymentId, 5_000);
  } catch (error) {
    log(shop, `webhook ${type}: reading payment ${paymentId} failed: ${errorText(error)}`, "error");
    // Also when Lenden doesn't know the payment: the saved API key is then of another Lenden app, and the event must not be lost.
    return reply(503, "lenden_unreachable");
  }

  try {
    const done = await applyPayment(ctx, orderId, fresh, `webhook ${type}`);
    if (!done) return reply(409, "busy");
  } catch (error) {
    log(shop, `webhook ${type}: applying payment ${paymentId} failed: ${errorText(error)}`, "error");
    return reply(503, "shopify_error");
  }
  return reply(200, "ok");
};
