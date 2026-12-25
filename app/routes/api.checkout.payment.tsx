import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { extensionState, type ExtensionRequest } from "../lenden/extension.server";

/** For the thank-you page extension: POST { orderId, confirmationNumber } with the checkout session token. */
export const loader = async ({ request }: LoaderFunctionArgs) => {
  // CORS preflight (OPTIONS) is answered by authenticate.public.checkout.
  await authenticate.public.checkout(request);
  return new Response(null, { status: 405 });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { sessionToken, cors } = await authenticate.public.checkout(request);
  const body = (await request.json().catch(() => ({}))) as ExtensionRequest;
  return cors(Response.json(await extensionState(sessionToken, body)));
};
