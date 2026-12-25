// Shopify bundles each extension from its own folder, so both carry the same block and texts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (extension: string, file: string) =>
  readFileSync(join(import.meta.dirname, "..", "extensions", extension, file), "utf8");

test("both extensions have the same payment block and texts", () => {
  for (const file of ["src/PaymentBlock.tsx", "locales/en.default.json", "locales/bn.json"]) {
    assert.equal(read("lenden-thank-you", file), read("lenden-order-status", file), file);
  }
});

test("the English and Bangla texts have the same keys", () => {
  const keys = (file: string) => Object.keys(JSON.parse(read("lenden-thank-you", file))).sort();
  assert.deepEqual(keys("locales/bn.json"), keys("locales/en.default.json"));
});
