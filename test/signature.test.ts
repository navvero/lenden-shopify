import { createHmac } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyLendenSignature } from "../app/lenden/signature.server";

const secret = "whsec_test";
const body = JSON.stringify({ id: "d1", event: "payment.paid", data: { payment: { id: "p1" } } });
const sign = (t: number, s = secret, b = body) => createHmac("sha256", s).update(`${t}.${b}`).digest("hex");

test("accepts a fresh, correct signature", () => {
  const t = 1_800_000_000;
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t)}`, secret, t + 10), true);
});

test("accepts upper-case hex and any v1 that matches", () => {
  const t = 1_800_000_000;
  assert.equal(verifyLendenSignature(body, `t=${t}, v1=${"0".repeat(64)}, v1=${sign(t).toUpperCase()}`, secret, t), true);
});

test("refuses a wrong secret, a changed body or a missing part", () => {
  const t = 1_800_000_000;
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t, "whsec_other")}`, secret, t), false);
  assert.equal(verifyLendenSignature(`${body} `, `t=${t},v1=${sign(t)}`, secret, t), false);
  assert.equal(verifyLendenSignature(body, `v1=${sign(t)}`, secret, t), false);
  assert.equal(verifyLendenSignature(body, `t=${t}`, secret, t), false);
  assert.equal(verifyLendenSignature(body, null, secret, t), false);
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t)}`, "", t), false);
  assert.equal(verifyLendenSignature(body, `t=${t},v1=abc`, secret, t), false);
});

test("refuses signatures older or newer than five minutes", () => {
  const t = 1_800_000_000;
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t)}`, secret, t + 300), true);
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t)}`, secret, t + 301), false);
  assert.equal(verifyLendenSignature(body, `t=${t},v1=${sign(t)}`, secret, t - 301), false);
});
