import { createHmac, timingSafeEqual } from "node:crypto";

/** Oldest signature accepted, in seconds. */
export const SIGNATURE_TOLERANCE = 300;

/**
 * Whether `X-Lenden-Signature: t=<unix>,v1=<hex>` signs the raw body with the secret and is at
 * most five minutes old (either way). Several `v1` values are accepted, as during a secret change.
 */
export function verifyLendenSignature(rawBody: string, header: string | null, secret: string, nowSeconds: number) {
  if (!secret || !header) return false;
  let t: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key === "t" && /^\d+$/.test(value)) t = Number(value);
    else if (key === "v1") signatures.push(value.toLowerCase());
  }
  if (t === null || signatures.length === 0 || Math.abs(nowSeconds - t) > SIGNATURE_TOLERANCE) return false;

  const expected = Buffer.from(createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex"));
  return signatures.some((signature) => {
    const given = Buffer.from(signature);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
