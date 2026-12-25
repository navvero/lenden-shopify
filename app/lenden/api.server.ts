/**
 * Small client for the Lenden REST API (v1).
 *
 * Every method resolves to the `payment` object or throws a `LendenError` whose `code` is
 * Lenden's error code (for example `external_id_conflict`).
 */

export type LendenStatus = "pending" | "review" | "paid" | "expired" | "cancelled" | "refunded";

export interface LendenPayment {
  id: string;
  status: LendenStatus;
  amount: string;
  fee: string | null;
  currency: string;
  description: string;
  externalId: string | null;
  metadata: Record<string, unknown> | null;
  checkoutUrl: string;
  expiresAt: string;
  createdAt: string;
  paidAt: string | null;
  paidAmount: string | null;
  refundedAmount: string | null;
  provider: string | null;
  trxId: string | null;
  payerNumber: string | null;
  smsConfirmed: boolean | null;
}

export interface CreatePaymentBody {
  amount: string;
  description?: string;
  externalId?: string;
  customer?: { name?: string; phone?: string; email?: string };
  metadata?: Record<string, unknown>;
  successUrl?: string;
  cancelUrl?: string;
  expiresInMinutes?: number;
}

export class LendenError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
  ) {
    super(message);
    this.name = "LendenError";
  }
}

const USER_AGENT = "Lenden-Shopify/1.0.0";

export class LendenApi {
  private readonly server: string;
  private readonly apiKey: string;

  constructor(server: string, apiKey: string) {
    this.server = server.trim().replace(/\/+$/, "");
    this.apiKey = apiKey.trim();
  }

  isConfigured() {
    return this.server !== "" && this.apiKey !== "";
  }

  /** Create a payment, or get the open or paid one for the same externalId. */
  createPayment(body: CreatePaymentBody) {
    return this.request("POST", "/api/v1/payments", body);
  }

  getPayment(id: string, timeoutMs = 20_000) {
    return this.request("GET", `/api/v1/payments/${encodeURIComponent(id)}`, undefined, timeoutMs);
  }

  /** The latest payment with this externalId. */
  findPayment(externalId: string) {
    return this.request("GET", `/api/v1/payments?externalId=${encodeURIComponent(externalId)}`);
  }

  /** Close a pending payment. */
  cancelPayment(id: string) {
    return this.request("POST", `/api/v1/payments/${encodeURIComponent(id)}/cancel`);
  }

  private async request(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<LendenPayment> {
    if (!this.isConfigured()) {
      throw new LendenError("not_configured", "Lenden server URL or API key is missing.");
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.apiKey}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await fetch(this.server + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never follow a redirect: it would carry the API key to another address.
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new LendenError("unreachable", `The Lenden server could not be reached: ${message}`);
    }

    const status = response.status;
    if ((status >= 300 && status < 400) || response.type === "opaqueredirect") {
      const location = response.headers.get("location") || "?";
      throw new LendenError(
        "server_redirects",
        `The Lenden server URL redirects to ${location}. Enter the final address (usually with https:// and without or with www.) in the settings.`,
        status,
      );
    }

    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }
    const payload = (data ?? {}) as { payment?: LendenPayment; error?: { code?: string; message?: string } };
    if (status >= 200 && status < 300 && payload.payment && typeof payload.payment === "object") {
      return payload.payment;
    }
    throw new LendenError(
      payload.error?.code ? String(payload.error.code) : `http_${status}`,
      payload.error?.message ? String(payload.error.message) : `Lenden answered with HTTP ${status}.`,
      status,
    );
  }
}
