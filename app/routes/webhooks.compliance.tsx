import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

/**
 * Mandatory privacy webhooks. The app keeps no customer data of its own: only order ids, the
 * Lenden payment ids made for them and the shop's Lenden settings. The buyer's name, phone and email
 * may have gone to the owner's own Lenden server with the payment; the owner deletes them there.
 * - customers/data_request: nothing to hand over.
 * - customers/redact: nothing customer-specific to delete.
 * - shop/redact (48 hours after uninstall): delete everything kept for the shop.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  if (topic === "SHOP_REDACT") {
    await db.$transaction([
      db.lendenOrder.deleteMany({ where: { shop } }),
      db.lendenSettings.deleteMany({ where: { shop } }),
      db.orderLock.deleteMany({ where: { key: { startsWith: `${shop}:` } } }),
      db.session.deleteMany({ where: { shop } }),
    ]);
  }
  return new Response();
};
