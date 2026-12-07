export interface PaystackInitRequest {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl?: string;
  metadata: Record<string, unknown>;
}

export interface PaystackInitResult {
  ok: true;
  authorizationUrl: string;
  accessCode: string;
  reference: string;
}

export interface PaystackVerifyResult {
  ok: true;
  reference: string;
  status: string; // success | failed | abandoned | ongoing | pending | reversed
  amountKobo: number;
  currency: string;
  channel: string | null;
  gatewayResponse: string | null;
  paidAt: string | null;
  customerEmail: string | null;
}

export interface PaystackRefundResult {
  ok: true;
  refundId: string | number;
  status: string;
  amountKobo: number;
  message: string;
}

export interface PaystackErrorResult {
  ok: false;
  httpStatus: number;
  code:
    | "MISSING_TEST_KEY"
    | "LIVE_KEY_BLOCKED"
    | "UNAUTHORIZED"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "UPSTREAM_ERROR"
    | "NETWORK_OR_TIMEOUT";
  message: string;
}

export type PaystackResponse<T> = T | PaystackErrorResult;

export interface PaystackClientConfig {
  secretKey: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export class PaystackClient {
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: PaystackClientConfig) {
    this.secretKey = (config.secretKey || "").trim();
    this.baseUrl = (config.baseUrl || "https://api.paystack.co").replace(/\/+$/, "");
    this.fetchImpl = config.fetchImpl || ((input, init) => fetch(input, init));
    this.timeoutMs = config.timeoutMs ?? 12000;
  }

  private validateKey(): PaystackErrorResult | null {
    if (!this.secretKey) {
      return {
        ok: false,
        httpStatus: 500,
        code: "MISSING_TEST_KEY",
        message: "PAYSTACK_SECRET_KEY is not configured on the MCP server.",
      };
    }
    if (this.secretKey.startsWith("sk_live_")) {
      return {
        ok: false,
        httpStatus: 400,
        code: "LIVE_KEY_BLOCKED",
        message:
          "Refused to call Paystack with a live key (sk_live_*). This sandbox agent only permits sk_test_* keys.",
      };
    }
    return null;
  }

  private async request<T>(
    path: string,
    init: RequestInit
  ): Promise<{ ok: true; data: T; rawMessage: string } | PaystackErrorResult> {
    const keyErr = this.validateKey();
    if (keyErr) return keyErr;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          "Content-Type": "application/json",
          ...(init.headers || {}),
        },
      });

      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }

      const apiMsg =
        (parsed && typeof parsed.message === "string" && parsed.message) ||
        `Paystack returned HTTP ${res.status}`;

      if (!res.ok || !parsed || parsed.status === false) {
        if (res.status === 401 || res.status === 403) {
          return { ok: false, httpStatus: res.status, code: "UNAUTHORIZED", message: apiMsg };
        }
        if (res.status === 404) {
          return { ok: false, httpStatus: 404, code: "NOT_FOUND", message: apiMsg };
        }
        if (res.status === 429) {
          return { ok: false, httpStatus: 429, code: "RATE_LIMITED", message: apiMsg };
        }
        return {
          ok: false,
          httpStatus: res.status || 502,
          code: "UPSTREAM_ERROR",
          message: apiMsg,
        };
      }

      return {
        ok: true,
        data: parsed.data as T,
        rawMessage: apiMsg,
      };
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "AbortError"
          ? `Paystack request timed out after ${this.timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : "Unknown network error calling Paystack";
      return {
        ok: false,
        httpStatus: 504,
        code: "NETWORK_OR_TIMEOUT",
        message: msg,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async initializeTransaction(
    input: PaystackInitRequest
  ): Promise<PaystackResponse<PaystackInitResult>> {
    const body: Record<string, unknown> = {
      email: input.email,
      amount: input.amountKobo,
      currency: "NGN",
      reference: input.reference,
      metadata: input.metadata,
    };
    if (input.callbackUrl) {
      body.callback_url = input.callbackUrl;
    }

    const res = await this.request<{
      authorization_url: string;
      access_code: string;
      reference: string;
    }>("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify(body),
    });

    if (!res.ok) return res;
    if (!res.data?.authorization_url) {
      return {
        ok: false,
        httpStatus: 502,
        code: "UPSTREAM_ERROR",
        message: "Paystack returned an empty authorization_url.",
      };
    }

    return {
      ok: true,
      authorizationUrl: res.data.authorization_url,
      accessCode: res.data.access_code,
      reference: res.data.reference,
    };
  }

  async verifyTransaction(
    reference: string
  ): Promise<PaystackResponse<PaystackVerifyResult>> {
    const encoded = encodeURIComponent(reference.trim());
    const res = await this.request<{
      reference: string;
      status: string;
      amount: number;
      currency: string;
      channel?: string | null;
      gateway_response?: string | null;
      paid_at?: string | null;
      customer?: { email?: string | null };
    }>(`/transaction/verify/${encoded}`, {
      method: "GET",
    });

    if (!res.ok) return res;
    if (!res.data?.status) {
      return {
        ok: false,
        httpStatus: 502,
        code: "UPSTREAM_ERROR",
        message: "Paystack verification returned an empty transaction payload.",
      };
    }

    return {
      ok: true,
      reference: res.data.reference,
      status: res.data.status.toLowerCase(),
      amountKobo: Number(res.data.amount || 0),
      currency: res.data.currency || "NGN",
      channel: res.data.channel ?? null,
      gatewayResponse: res.data.gateway_response ?? null,
      paidAt: res.data.paid_at ?? null,
      customerEmail: res.data.customer?.email ?? null,
    };
  }

  async createRefund(
    reference: string,
    amountKobo?: number,
    merchantNote?: string
  ): Promise<PaystackResponse<PaystackRefundResult>> {
    const body: Record<string, unknown> = {
      transaction: reference.trim(),
    };
    if (amountKobo && amountKobo > 0) {
      body.amount = amountKobo;
    }
    if (merchantNote) {
      body.merchant_note = merchantNote;
    }

    const res = await this.request<{
      id?: string | number;
      status?: string;
      amount?: number;
    }>("/refund", {
      method: "POST",
      body: JSON.stringify(body),
    });

    if (!res.ok) return res;

    return {
      ok: true,
      refundId: res.data?.id ?? "refund_queued",
      status: res.data?.status ?? "pending",
      amountKobo: Number(res.data?.amount ?? amountKobo ?? 0),
      message: res.rawMessage,
    };
  }
}
