import { test } from "node:test";
import assert from "node:assert/strict";
import { addNoteLine, bdPhone, formatTaka, lendenEmail, numericId, providerName, shopDomain, toPaisa } from "../app/lenden/format";
import { isLendenGateway, normalizeServerUrl } from "../app/lenden/validate";

test("money in paisa", () => {
  assert.equal(toPaisa("1250.50"), 125050);
  assert.equal(toPaisa("0.1"), 10);
  assert.equal(toPaisa(19.99), 1999);
  assert.equal(toPaisa(null), null);
  assert.equal(toPaisa("abc"), null);
  assert.equal(formatTaka(125050), "1250.50");
});

test("Bangladeshi mobile numbers", () => {
  assert.equal(bdPhone("+880 1700-000001"), "01700000001");
  assert.equal(bdPhone("8801700000001"), "01700000001");
  assert.equal(bdPhone("০১৭০০০০০০০১"), "01700000001");
  assert.equal(bdPhone("1700000001"), "01700000001");
  assert.equal(bdPhone("01200000001"), null);
  assert.equal(bdPhone("+1 415 555 0100"), null);
  assert.equal(bdPhone(null), null);
});

test("only emails Lenden accepts", () => {
  assert.equal(lendenEmail(" buyer.one+shop@mail.example.com "), "buyer.one+shop@mail.example.com");
  assert.equal(lendenEmail("o'neil@example.com"), "o'neil@example.com");
  assert.equal(lendenEmail("a..b@example.com"), null);
  assert.equal(lendenEmail("x!y@example.com"), null);
  assert.equal(lendenEmail(`${"a".repeat(120)}@example.com`), null);
  assert.equal(lendenEmail(null), null);
});

test("ids and shop domains", () => {
  assert.equal(numericId("gid://shopify/Order/5551234567"), "5551234567");
  assert.equal(numericId("gid://shopify/OrderIdentity/42"), "42");
  assert.equal(numericId(42), "42");
  assert.equal(numericId("abc"), null);
  assert.equal(shopDomain("https://my-shop.myshopify.com"), "my-shop.myshopify.com");
  assert.equal(shopDomain("My-Shop.myshopify.com"), "my-shop.myshopify.com");
  assert.equal(shopDomain("evil.example.com"), null);
  assert.equal(shopDomain("my-shop.myshopify.com.evil.com"), null);
  assert.equal(providerName("bkash"), "bKash");
});

test("server URL: https only, tidy", () => {
  assert.deepEqual(normalizeServerUrl(" https://pay.example.com/ "), { url: "https://pay.example.com" });
  assert.deepEqual(normalizeServerUrl("https://example.com/lenden/"), { url: "https://example.com/lenden" });
  assert.deepEqual(normalizeServerUrl(""), { url: "" });
  assert.ok("error" in normalizeServerUrl("http://pay.example.com"));
  assert.ok("error" in normalizeServerUrl("pay.example.com"));
  assert.ok("error" in normalizeServerUrl("https://user:pass@pay.example.com"));
  assert.ok("error" in normalizeServerUrl("https://pay.example.com/?x=1"));
  // Plain http only for development hosts, and never in production.
  assert.deepEqual(normalizeServerUrl("http://localhost:5191"), { url: "http://localhost:5191" });
  const env = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  assert.ok("error" in normalizeServerUrl("http://localhost:5191"));
  process.env.NODE_ENV = env;
});

test("payment method name matching", () => {
  assert.equal(isLendenGateway(["bKash / Nagad (Lenden)"], " bkash / nagad (lenden) "), true);
  assert.equal(isLendenGateway(["Cash on Delivery (COD)"], "bKash / Nagad (Lenden)"), false);
  assert.equal(isLendenGateway(["bKash"], ""), false);
});

test("order notes keep the buyer's text and drop the oldest Lenden lines when full", () => {
  assert.equal(addNoteLine(null, "[Lenden 1] a"), "[Lenden 1] a");
  assert.equal(addNoteLine("Call first\n", "[Lenden 1] a"), "Call first\n[Lenden 1] a");
  const old = Array.from({ length: 60 }, (_, i) => `[Lenden ${i}] ${"x".repeat(80)}`);
  const lines = addNoteLine(["Call first", ...old].join("\n"), "[Lenden new] paid").split("\n");
  assert.ok(lines.join("\n").length <= 5000);
  assert.equal(lines[0], "Call first");
  assert.equal(lines.at(-1), "[Lenden new] paid");
  assert.ok(!lines.includes(old[0]) && lines.includes(old[59]));
});
