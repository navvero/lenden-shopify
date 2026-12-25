import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { numericId } from "../lenden/format";
import { closeStalePayment, errorText, log, shopContext } from "../lenden/sync.server";

/**
 * orders/cancelled, orders/paid and orders/edited: close the order's open Lenden payment when it no
 * longer fits, so the buyer can't pay a cancelled order, pay twice or pay an old amount.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const { id, order_edit: edit } = payload as { id?: number | string; order_edit?: { order_id?: number | string } };
  const orderId = numericId(edit?.order_id ?? id);
  if (!orderId) return new Response();
  const ctx = await shopContext(shop);
  if (!ctx) return new Response();
  try {
    if (await closeStalePayment(ctx, orderId)) return new Response();
  } catch (error) {
    log(shop, `order ${orderId}: closing its payment failed: ${errorText(error)}`, "error");
  }
  // Shopify sends the webhook again.
  return new Response(null, { status: 503 });
};
