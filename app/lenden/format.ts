/** Helpers shared by the server code. Amounts are handled in paisa (integers) to avoid float errors. */

/** "1250.5" → 125050; null for anything that isn't a Taka amount. */
export function toPaisa(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

/** 125050 → "1250.50" */
export function formatTaka(paisa: number) {
  return (paisa / 100).toFixed(2);
}

/** A Bangladeshi mobile number as Lenden accepts it (01XXXXXXXXX), or null. */
export function bdPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const bangla = "০১২৩৪৫৬৭৮৯";
  const latin = raw.replace(/[০-৯]/g, (digit) => String(bangla.indexOf(digit)));
  const phone = latin.replace(/[\s\-().]/g, "");
  const match = /^(?:\+?880|0)?(1[3-9]\d{8})$/.exec(phone);
  return match ? `0${match[1]}` : null;
}

/** The email if Lenden accepts it (it is optional there, but a malformed one fails the whole payment), or null. */
export function lendenEmail(raw: string | null | undefined): string | null {
  const email = raw?.trim() ?? "";
  const pattern = /^(?!\.)(?!.*\.\.)[A-Za-z0-9_'+\-.]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
  return email.length <= 120 && pattern.test(email) ? email : null;
}

const PROVIDERS: Record<string, string> = {
  bkash: "bKash",
  nagad: "Nagad",
  rocket: "Rocket",
  upay: "Upay",
  cellfin: "CellFin",
  tap: "Tap",
  okwallet: "OK Wallet",
  ipay: "iPay",
  pathaopay: "Pathao Pay",
};

/** Wallet name for order notes. */
export function providerName(slug: string) {
  return PROVIDERS[slug] ?? slug;
}

/** "gid://shopify/Order/123" or "123" → "123"; null when it isn't an order id. */
export function numericId(value: string | number | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const match = /(\d+)$/.exec(String(value));
  return match ? match[1] : null;
}

export function orderGid(orderId: string) {
  return `gid://shopify/Order/${orderId}`;
}

/** "https://shop.myshopify.com/..." or "shop.myshopify.com" → "shop.myshopify.com"; null otherwise. */
export function shopDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const host = value.replace(/^https?:\/\//i, "").split("/")[0].toLowerCase();
  return /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(host) ? host : null;
}

/** Longest order note Shopify keeps. */
const NOTE_MAX = 5_000;

/**
 * An order note with a line added at the end. When the note gets too long, the oldest Lenden lines
 * go first; what the buyer or the store wrote is kept.
 */
export function addNoteLine(note: string | null | undefined, line: string) {
  const lines = note?.trimEnd() ? [...note.trimEnd().split("\n"), line] : [line];
  while (lines.join("\n").length > NOTE_MAX) {
    const oldest = lines.findIndex((text) => text.startsWith("[Lenden "));
    if (oldest === -1 || oldest === lines.length - 1) break;
    lines.splice(oldest, 1);
  }
  return lines.join("\n").slice(-NOTE_MAX);
}
