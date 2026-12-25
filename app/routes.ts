import { index, route, type RouteConfig } from "@react-router/dev/routes";

export default [
  index("routes/_index.tsx"),
  route("app", "routes/app.tsx", [index("routes/app._index.tsx")]),
  route("auth/*", "routes/auth.$.tsx"),

  // Buyers: the payment link, and the thank-you and order status page extensions.
  route("pay/:shop/:order/:sig", "routes/pay.$shop.$order.$sig.tsx"),
  route("api/checkout/payment", "routes/api.checkout.payment.tsx"),
  route("api/account/payment", "routes/api.account.payment.tsx"),

  // Webhooks from Lenden and Shopify (the Shopify ones are listed in shopify.app.toml).
  route("webhooks/lenden", "routes/webhooks.lenden.tsx"),
  route("webhooks/orders/create", "routes/webhooks.orders.create.tsx"),
  route("webhooks/orders/cancelled", "routes/webhooks.orders.cancelled.tsx"),
  route("webhooks/app/uninstalled", "routes/webhooks.app.uninstalled.tsx"),
  route("webhooks/app/scopes_update", "routes/webhooks.app.scopes_update.tsx"),
  route("webhooks/compliance", "routes/webhooks.compliance.tsx"),
] satisfies RouteConfig;
