// The Lenden webhook route: signature, ping and payments that aren't the shop's.
import "./env";
import { createHmac } from "node:crypto";
import { before, test } from "node:test";
import assert from "node:assert/strict";
import db from "../app/db.server";
import { saveSettings } from "../app/lenden/settings.server";
import { action } from "../app/routes/webhooks.lenden";

const SHOP = "hook-shop.myshopify.com";
const SECRET = "whsec_hook";

before(async () => {
  await saveSettings(SHOP, {
    serverUrl: "https://lenden.example.com",
    apiKey: "lak_hook",
    webhookSecret: SECRET,
    methodName: "bKash (Lenden)",
    sendCustomer: false,
  });
  // The offline session Shopify would have stored at install.
  await db.session.create({
    data: { id: `offline_${SHOP}`, shop: SHOP, state: "", isOnline: false, accessToken: "shpat_test", scope: "read_orders,write_orders" },
  });
});

function call(body: string, signature: string | null, shop = SHOP) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (signature !== null) headers.set("X-Lenden-Signature", signature);
  const request = new Request(`https://app.example.com/webhooks/lenden?shop=${shop}`, { method: "POST", headers, body });
  return action({ request, params: {}, context: {} } as Parameters<typeof action>[0]);
}

const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = SECRET) =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;

test("refuses a missing, wrong or old signature", async () => {
  const body = JSON.stringify({ id: "d1", event: "ping", data: {} });
  assert.equal((await call(body, null)).status, 401);
  assert.equal((await call(body, sign(body, undefined, "whsec_other"))).status, 401);
  assert.equal((await call(body, sign(body, Math.floor(Date.now() / 1000) - 600))).status, 401);
});

test("answers a ping", async () => {
  const body = JSON.stringify({ id: "d2", event: "ping", data: {} });
  const response = await call(body, sign(body));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { result: "pong" });
});

test("ignores payments of other shops or unknown orders, without calling Lenden", async () => {
  for (const payment of [
    { id: "pay_x", externalId: "123", metadata: { shop: "other-shop.myshopify.com", orderId: "123" } },
    { id: "pay_y", externalId: "999", metadata: { shop: SHOP, orderId: "999" } },
    { id: "pay_z", externalId: null, metadata: null },
  ]) {
    const body = JSON.stringify({ id: "d3", event: "payment.paid", data: { payment } });
    const response = await call(body, sign(body));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { result: "ignored" });
  }
});

test("a shop that isn't set up or isn't a Shopify domain", async () => {
  const body = JSON.stringify({ id: "d4", event: "ping", data: {} });
  assert.equal((await call(body, sign(body), "evil.example.com")).status, 400);
  assert.equal((await call(body, sign(body), "unknown-shop.myshopify.com")).status, 503);
});
