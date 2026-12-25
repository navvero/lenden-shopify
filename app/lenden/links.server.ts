import { createHmac, timingSafeEqual } from "node:crypto";
import { linkSecretFor } from "./settings.server";

/**
 * The buyer's payment link for an order: `<app>/pay/<shop>/<orderId>/<signature>`. It never
 * expires: opening it reuses the order's open Lenden payment or starts a new one. The signature
 * uses a random per-shop secret, so links can't be made up for other orders.
 */

function sign(secret: string, shop: string, orderId: string) {
  return createHmac("sha256", secret).update(`pay:${shop}:${orderId}`).digest("base64url").slice(0, 32);
}

export function appUrl() {
  return (process.env.SHOPIFY_APP_URL || "").replace(/\/+$/, "");
}

export async function payLink(shop: string, orderId: string) {
  const secret = await linkSecretFor(shop);
  if (!secret) return null;
  return `${appUrl()}/pay/${encodeURIComponent(shop)}/${orderId}/${sign(secret, shop, orderId)}`;
}

export async function verifyPayLink(shop: string, orderId: string, signature: string) {
  const secret = await linkSecretFor(shop);
  if (!secret || !/^\d+$/.test(orderId)) return false;
  const expected = Buffer.from(sign(secret, shop, orderId));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
