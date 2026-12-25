import { reactRouter } from "@react-router/dev/vite";
import { defineConfig } from "vite";

// `shopify app dev` serves the app through a tunnel and passes the tunnel's address in HOST.
if (process.env.HOST) process.env.SHOPIFY_APP_URL ||= process.env.HOST;
const { hostname } = new URL(process.env.SHOPIFY_APP_URL || "http://localhost");

export default defineConfig({
  plugins: [reactRouter()],
  server: {
    port: Number(process.env.PORT) || 3000,
    allowedHosts: [hostname],
    cors: { preflightContinue: true },
    // The tunnel is public: serve only the code, never the database or other project files.
    fs: { allow: ["app", "node_modules"] },
    hmr:
      hostname === "localhost"
        ? { protocol: "ws", host: "localhost", port: 64999, clientPort: 64999 }
        : { protocol: "wss", host: hostname, port: Number(process.env.FRONTEND_PORT) || 8002, clientPort: 443 },
  },
  build: { assetsInlineLimit: 0 },
});
