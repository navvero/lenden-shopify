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
export function providerName(slug: string | null | undefined) {
  if (!slug) return "a wallet";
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
