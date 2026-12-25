import type { JwtPayload } from "@shopify/shopify-app-react-router/server";
import { numericId, shopDomain } from "./format";
import { payLink } from "./links.server";
import { fetchOrder } from "./shopify-orders.server";
import { errorText, log, orderIsPaid, refreshCurrentPayment, shopContext, takesLenden, type ShopContext } from "./sync.server";

/**
 * What the thank-you and order status extensions show for an order:
 * - `none`: not a Lenden order (or the app isn't set up): show nothing.
 * - `waiting`: the order isn't ready in Shopify yet: ask again shortly.
 * - `pay`: show the "Pay now" button (`url` is the order's payment link).
 * - `review`: the payment is being checked (bank transfer or QR proof).
 * - `paid`, `cancelled`, `error`.
 */
type ExtensionState =
  | { state: "none" }
  | { state: "waiting" }
  | { state: "pay" | "review"; url: string }
  | { state: "paid" }
  | { state: "cancelled" }
  | { state: "error" };

export interface ExtensionRequest {
  orderId?: unknown;
  confirmationNumber?: unknown;
}

export async function extensionState(sessionToken: JwtPayload, body: ExtensionRequest): Promise<ExtensionState> {
  const shop = shopDomain(sessionToken.dest);
  const orderId = numericId(typeof body.orderId === "string" || typeof body.orderId === "number" ? body.orderId : null);
  if (!shop || !orderId) return { state: "none" };
  const ctx = await shopContext(shop);
  if (!ctx) return { state: "none" };
  try {
    return await orderState(ctx, orderId, String(body.confirmationNumber ?? ""));
  } catch (error) {
    log(shop, `order ${orderId}: extension request failed: ${errorText(error)}`, "error");
    return { state: "error" };
  }
}

/**
 * Only looks: a payment is made when the order is placed or when the buyer presses "Pay now", never
 * because a page was opened. A new payment closes the one before it, which may still be waiting for a late SMS.
 */
export async function orderState(ctx: ShopContext, orderId: string, confirmationNumber: string): Promise<ExtensionState> {
  const order = await fetchOrder(ctx.admin, orderId);
  if (!order) return { state: "waiting" };
  // The session token proves the shop, not the buyer; order ids can be guessed, this random code can't.
  if (!order.confirmationNumber || order.confirmationNumber !== confirmationNumber) return { state: "none" };
  if (!(await takesLenden(ctx, order)) || order.outstanding.currencyCode !== "BDT") return { state: "none" };
  if (order.cancelledAt) return { state: "cancelled" };
  if (orderIsPaid(order)) return { state: "paid" };

  const url = await payLink(ctx.shop, orderId);
  if (!url) return { state: "none" };
  const payment = await refreshCurrentPayment(ctx, orderId, "extension");
  if (payment?.status === "paid" || payment?.status === "refunded") return { state: "paid" };
  return { state: payment?.status === "review" ? "review" : "pay", url };
}
