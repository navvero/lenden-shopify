import { redirect, type LoaderFunctionArgs } from "react-router";
import { page } from "../lenden/page.server";

/** The app's address: Shopify opens it with the shop's details; anyone else gets a short note. */
export const loader = ({ request }: LoaderFunctionArgs) => {
  const { search, searchParams } = new URL(request.url);
  if (searchParams.get("shop")) return redirect(`/app${search}`);
  return page(200, "Lenden for Shopify", "Open this app from your Shopify admin: Apps → Lenden.");
};
