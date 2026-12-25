import type { JwtPayload } from "@shopify/shopify-app-react-router/server";
import { numericId, shopDomain } from "./format";
import { payLink } from "./links.server";
import { fetchOrder } from "./shopify-orders.server";
import { ensurePayment, errorText, log, shopContext } from "./sync.server";

/**
 * What the thank-you and order status extensions show for an order:
 * - `none`: not a Lenden order (or the app isn't set up): show nothing.
 * - `waiting`: the order isn't ready in Shopify yet: ask again shortly.
 * - `pay`: show the "Pay now" button (`url` is the order's payment link).
 * - `review`: the payment is being checked (bank transfer or QR proof).
 * - `paid`, `cancelled`, `error`.
 */
export type ExtensionState =
  | { state: "none" }
  | { state: "waiting" }
  | { state: "pay" | "review"; url: string }
  | { state: "paid" }
  | { state: "cancelled" }
  | { state: "error"; message: string };

/** A buyer's thank-you page may be opened without a customer account; only recent orders then. */
const GUEST_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function extensionState(sessionToken: JwtPayload, rawOrderId: unknown): Promise<ExtensionState> {
  const shop = shopDomain(sessionToken.dest);
  const orderId = numericId(typeof rawOrderId === "string" || typeof rawOrderId === "number" ? rawOrderId : null);
  if (!shop || !orderId) return { state: "none" };
  const ctx = await shopContext(shop);
  if (!ctx) return { state: "none" };

  try {
    const order = await fetchOrder(ctx.admin, orderId);
    if (!order) return { state: "waiting" };
    // The session token proves the shop, not the buyer: tie the order to the signed-in customer
    // when there is one, and otherwise answer only for recent orders.
    const customer = typeof sessionToken.sub === "string" && sessionToken.sub.includes("Customer") ? sessionToken.sub : null;
    if (customer) {
      if (order.customerId && numericId(order.customerId) !== numericId(customer)) return { state: "none" };
    } else if (Date.now() - new Date(order.createdAt).getTime() > GUEST_WINDOW_MS) {
      return { state: "none" };
    }

    const result = await ensurePayment(ctx, orderId, "extension");
    switch (result.kind) {
      case "pending":
      case "review": {
        const url = (await payLink(shop, orderId)) ?? result.checkoutUrl;
        return { state: result.kind === "pending" ? "pay" : "review", url };
      }
      case "paid":
        return { state: "paid" };
      case "cancelled":
        return { state: "cancelled" };
      case "not_found":
      case "busy":
        return { state: "waiting" };
      case "error":
        return { state: "error", message: result.message };
      default:
        return { state: "none" };
    }
  } catch (error) {
    log(shop, `order ${orderId}: extension request failed: ${errorText(error)}`, "error");
    return { state: "error", message: "The payment could not be loaded. Please reload the page." };
  }
}
