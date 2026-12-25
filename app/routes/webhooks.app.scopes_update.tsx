import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import { authenticate } from "../shopify.server";

/** app/scopes_update: keep the scopes stored with the shop's session up to date. */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload, session } = await authenticate.webhook(request);
  const { current } = payload as { current?: string[] };
  if (session && current) {
    await db.session.updateMany({ where: { id: session.id }, data: { scope: current.join(",") } });
  }
  return new Response();
};
