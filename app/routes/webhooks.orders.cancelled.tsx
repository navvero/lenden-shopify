import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { numericId } from "../lenden/format";
import { cancelForCancelledOrder, errorText, log, shopContext } from "../lenden/sync.server";

/** orders/cancelled: close the order's pending Lenden payment, so it can't be paid any more. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const orderId = numericId((payload as { id?: number | string }).id);
  if (!orderId) return new Response();
  const ctx = await shopContext(shop);
  if (!ctx) return new Response();
  try {
    await cancelForCancelledOrder(ctx, orderId);
  } catch (error) {
    log(shop, `order ${orderId}: ${errorText(error)}`, "error");
    // Shopify retries the webhook.
    return new Response(null, { status: 503 });
  }
  return new Response();
};
