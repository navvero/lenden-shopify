import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { numericId } from "../lenden/format";
import { isLendenGateway } from "../lenden/settings.server";
import { ensurePayment, errorText, log, shopContext } from "../lenden/sync.server";

/**
 * orders/create: start the Lenden payment for orders placed with the watched manual payment
 * method, so the buyer's payment link is ready. Shopify wants an answer within 5 seconds, so the
 * work runs after the answer; if it fails, the payment is made when the buyer opens the link.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);
  const order = payload as { id?: number | string; payment_gateway_names?: string[] };
  const orderId = numericId(order.id);
  if (!orderId) return new Response();

  const ctx = await shopContext(shop);
  if (!ctx || !isLendenGateway(order.payment_gateway_names ?? [], ctx.settings.methodName)) {
    return new Response();
  }

  void ensurePayment(ctx, orderId, "order created")
    .then((result) => log(shop, `order ${orderId}: ${result.kind} after orders/create.`))
    .catch((error) => log(shop, `order ${orderId}: starting the payment failed: ${errorText(error)}`, "error"));
  return new Response();
};
