import type { Config } from "@react-router/dev/config";

export default {
  // Behind an HTTPS proxy the server sees http:// requests, so React Router's origin check would
  // refuse every save. The check guards cookie sign-ins; here each request carries Shopify's
  // session token instead, which other sites can't get.
  allowedActionOrigins: ["**"],
  future: {
    v8_middleware: true,
    v8_splitRouteModules: true,
    v8_viteEnvironmentApi: true,
    v8_trailingSlashAwareDataRequests: true,
    // Off: requests for a page's data would keep their internal ".data" address, and Shopify's
    // library sends people back to the address it sees.
    v8_passThroughRequests: false,
  },
} satisfies Config;
