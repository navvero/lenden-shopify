import { useEffect, useState } from "preact/hooks";

/**
 * Asks the app what to show for the order and renders it: a "Pay now" button while the order
 * waits for its Lenden payment, or a short status once it is paid or being checked.
 */

type State =
  | { state: "loading" }
  | { state: "none" }
  | { state: "waiting" }
  | { state: "pay" | "review"; url: string }
  | { state: "paid" }
  | { state: "cancelled" }
  | { state: "error" };

interface Props {
  /** Path on the app server, for example "/api/checkout/payment". */
  path: string;
  /** Order id (a GID or a number), or null while it isn't known. */
  orderId: string | null;
  /** The order's random confirmation number; the app answers only when it matches. */
  confirmationNumber: string;
}

/** How often and how many times to ask again: soon while Shopify makes the order, slower while a payment is checked. */
const AGAIN = { waiting: { ms: 3_000, times: 20 }, review: { ms: 15_000, times: 60 } };

function appUrl() {
  const entry = shopify.appMetafields.value.find(
    (item) => item.metafield.key === "app_url" && item.metafield.namespace.includes("lenden"),
  );
  return entry ? String(entry.metafield.value).replace(/\/+$/, "") : "";
}

function t(key: string) {
  return shopify.i18n.translate(key);
}

/** Ask the app once; null when the request failed. */
async function ask(base: string, path: string, order: { orderId: string; confirmationNumber: string }): Promise<State> {
  try {
    const token = await shopify.sessionToken.get();
    const response = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(order),
    });
    return response.ok ? ((await response.json()) as State) : { state: "error" };
  } catch {
    return { state: "error" };
  }
}

export function PaymentBlock({ path, orderId, confirmationNumber }: Props) {
  // Read while rendering, so the block starts once Shopify delivers the metafield.
  const base = appUrl();
  const [result, setResult] = useState<State>({ state: "loading" });

  useEffect(() => {
    if (!orderId || !base) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (attempt: number) => {
      const next = await ask(base, path, { orderId, confirmationNumber });
      if (stopped) return;
      // Ask again while the order is being made in Shopify, or while a payment is being checked.
      const pace = next.state === "waiting" || next.state === "review" ? AGAIN[next.state] : null;
      const again = pace !== null && attempt < pace.times;
      setResult(next.state === "waiting" && !again ? { state: "error" } : next);
      if (again) timer = setTimeout(() => void run(attempt + 1), pace.ms);
    };
    void run(0);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [base, confirmationNumber, orderId, path]);

  switch (result.state) {
    case "loading":
    case "waiting":
      return orderId && base ? (
        <s-banner heading={t("heading")}>
          <s-stack direction="inline" gap="base" alignItems="center">
            <s-spinner />
            <s-text>{t("preparing")}</s-text>
          </s-stack>
        </s-banner>
      ) : null;
    case "pay":
      return (
        <s-banner heading={t("heading")} tone="warning">
          <s-stack gap="base">
            <s-text>{t("payText")}</s-text>
            <s-button variant="primary" href={result.url}>
              {t("payButton")}
            </s-button>
          </s-stack>
        </s-banner>
      );
    case "review":
      return (
        <s-banner heading={t("heading")} tone="info">
          <s-stack gap="base">
            <s-text>{t("reviewText")}</s-text>
            <s-link href={result.url}>{t("reviewLink")}</s-link>
          </s-stack>
        </s-banner>
      );
    case "paid":
      return (
        <s-banner heading={t("paidHeading")} tone="success">
          <s-text>{t("paidText")}</s-text>
        </s-banner>
      );
    case "error":
      return (
        <s-banner heading={t("heading")} tone="critical">
          <s-text>{t("error")}</s-text>
        </s-banner>
      );
    default:
      return null;
  }
}
