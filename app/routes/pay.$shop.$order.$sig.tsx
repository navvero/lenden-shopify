import type { LoaderFunctionArgs } from "react-router";
import { redirect } from "react-router";
import { shopDomain } from "../lenden/format";
import { verifyPayLink } from "../lenden/links.server";
import { page } from "../lenden/page.server";
import { fetchStatusPageUrl } from "../lenden/shopify-orders.server";
import { ensurePayment, errorText, log, refreshCurrentPayment, shopContext, type ShopContext } from "../lenden/sync.server";

/**
 * The buyer's payment link: /pay/<shop>/<orderId>/<signature>
 *
 * Opening it reuses the order's open Lenden payment or makes a new one (after an expiry, or when
 * the amount due changed) and sends the buyer to the Lenden payment page. Lenden sends the buyer
 * back to the same link with ?return=1: the payment is checked at once (in case the webhook is
 * late) and the buyer goes on to the order status page.
 */
const noStore = { headers: { "Cache-Control": "no-store" } };

/** On to the order status page, or a short message when Shopify doesn't give the app its address. */
async function toOrder(ctx: ShopContext, orderId: string, title: string, text: string) {
  const url = await fetchStatusPageUrl(ctx.admin, orderId);
  if (url) throw redirect(url, noStore);
  return page(200, title, `${text} You can see the order from the link in your confirmation email.`);
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const shop = shopDomain(params.shop);
  const orderId = params.order ?? "";
  if (!shop || !(await verifyPayLink(shop, orderId, params.sig ?? ""))) {
    return page(404, "Link not found", "This payment link isn't valid. Use the link from your order confirmation.");
  }
  const ctx = await shopContext(shop);
  if (!ctx) {
    return page(503, "Payment unavailable", "Payments can't be taken for this store right now. Please try again later.");
  }

  const returning = new URL(request.url).searchParams.has("return");
  try {
    if (returning) {
      const payment = await refreshCurrentPayment(ctx, orderId, "buyer returned");
      return payment?.status === "paid"
        ? await toOrder(ctx, orderId, "Payment received", "Thank you, your payment is confirmed.")
        : await toOrder(ctx, orderId, "Thank you", "Your order is updated as soon as the payment is confirmed.");
    }

    const result = await ensurePayment(ctx, orderId, "payment link");
    switch (result.kind) {
      case "pending":
      case "review":
        throw redirect(result.checkoutUrl, noStore);
      case "paid":
        return await toOrder(ctx, orderId, "Already paid", "This order is paid; nothing more is due.");
      case "cancelled":
        return page(410, "Order cancelled", "This order was cancelled, so it can't be paid any more.");
      case "not_found":
        return page(404, "Order not found", "This order no longer exists, or it is too old to be paid here. Please contact the store.");
      case "not_lenden":
        return page(409, "Another payment method", "This order isn't paid with this payment method any more.");
      case "wrong_currency":
        return page(409, "Payment unavailable", "This payment method takes Taka (BDT) only.");
      case "busy":
        return page(503, "One moment", "This order is being updated. Please open the link again in a few seconds.");
      case "error":
        return page(503, "Payment unavailable", "The payment could not be started. Please try again in a moment.");
    }
  } catch (error) {
    if (error instanceof Response) throw error;
    log(shop, `order ${orderId}: payment link failed: ${errorText(error)}`, "error");
    return page(503, "Payment unavailable", "The payment could not be started. Please try again in a moment.");
  }
};
