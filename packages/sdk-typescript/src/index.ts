import crypto from 'node:crypto';

export interface OttuneConfig {
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export class OttuneError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'OttuneError';
  }
}

export interface PayPaymentIntent {
  id: string;
  paymentReference: string;
  merchantId: string;
  amountCredits: number;
  feeCredits: number;
  merchantNetCredits: number;
  refundedCredits: number;
  description: string;
  merchantReference: string;
  status: string;
  expiresAt: string;
  createdAt: string;
}

export interface PayPaymentLink {
  id: string;
  code: string;
  productName: string;
  amountCredits: number;
  reusable: boolean;
  url: string;
  active: boolean;
}

export interface MerchantBalance {
  merchantId: string;
  merchantCode: string;
  walletId: string;
  availableCredits: number;
  pendingCredits: number;
  environment: 'SANDBOX' | 'LIVE';
}

export interface ConnectProvider {
  id: string;
  displayName: string;
  integrationStatus: 'SANDBOX' | 'READ_ONLY' | 'AUTHORIZED' | 'UNAVAILABLE';
  creditDepositSupported: boolean;
  capabilities: Array<{ capabilityKey: string; supported: boolean; mode: string; notes: string }>;
}

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
}

export class Ottune {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  public readonly pay: {
    create: (
      params: {
        amountCredits: number;
        description?: string;
        merchantReference?: string;
        successUrl?: string;
        cancelUrl?: string;
        expiresInSeconds?: number;
      },
      options?: { idempotencyKey?: string },
    ) => Promise<{ paymentIntent: PayPaymentIntent; checkoutUrl: string; deduplicated: boolean }>;
    retrieve: (paymentId: string) => Promise<{ paymentIntent: PayPaymentIntent }>;
    capture: (paymentId: string) => Promise<{ paymentIntent: PayPaymentIntent }>;
    cancel: (paymentId: string) => Promise<{ paymentIntent: PayPaymentIntent }>;
    refund: (
      paymentId: string,
      params: { amountCredits: number; reason?: string },
      options?: { idempotencyKey?: string },
    ) => Promise<{ refund: Record<string, unknown>; intent: PayPaymentIntent }>;
    list: () => Promise<{ transactions: PayPaymentIntent[]; settlements: Record<string, unknown>[] }>;
  };

  public readonly paymentLinks: {
    create: (params: {
      productName: string;
      amountCredits: number;
      description?: string;
      reusable?: boolean;
      reference?: string;
      successUrl?: string;
      cancelUrl?: string;
      expiresInHours?: number;
    }) => Promise<{ paymentLink: PayPaymentLink }>;
    list: () => Promise<{ links: PayPaymentLink[] }>;
  };

  public readonly merchant: {
    getBalance: () => Promise<MerchantBalance>;
    listTransactions: () => Promise<{ transactions: PayPaymentIntent[]; settlements: Record<string, unknown>[] }>;
  };

  public readonly webhooks: {
    verifySignature: (params: {
      rawBody: string;
      signature: string;
      timestamp: number;
      secret: string;
      toleranceSeconds?: number;
    }) => boolean;
    constructEvent: <T = Record<string, unknown>>(params: {
      rawBody: string;
      signature: string;
      timestamp: number;
      secret: string;
      toleranceSeconds?: number;
    }) => T;
  };

  public readonly connect: {
    listProviders: () => Promise<{ providers: ConnectProvider[]; disclaimer: string }>;
    getProviderCapabilities: (providerId: string) => Promise<{ provider: ConnectProvider; models: unknown[] }>;
    getPricing: (modelId?: string) => Promise<{ snapshots: unknown[]; fxRate: unknown; denomination: unknown }>;
  };

  constructor(config: OttuneConfig) {
    if (!config.apiKey || typeof config.apiKey !== 'string') {
      throw new OttuneError('INVALID_CONFIG', 'Ottune apiKey is required', 400);
    }
    this.apiKey = config.apiKey.trim();
    this.baseUrl = (config.baseUrl || 'http://localhost:3000').replace(/\/$/, '');
    this.timeoutMs = config.timeoutMs ?? 10_000;
    this.maxRetries = config.maxRetries ?? 2;
    this.fetchImpl = config.fetchImpl ?? fetch;

    this.pay = {
      create: (params, options) =>
        this.request('POST', '/api/v1/pay/payment-intents', params, {
          idempotencyKey: options?.idempotencyKey,
        }),
      retrieve: (id) => this.request('GET', `/api/v1/pay/payment-intents/${encodeURIComponent(id)}`),
      capture: (id) => this.request('POST', `/api/v1/pay/payment-intents/${encodeURIComponent(id)}/capture`),
      cancel: (id) => this.request('POST', `/api/v1/pay/payment-intents/${encodeURIComponent(id)}/cancel`),
      refund: (id, params, options) =>
        this.request('POST', `/api/v1/pay/payment-intents/${encodeURIComponent(id)}/refund`, params, {
          idempotencyKey: options?.idempotencyKey,
        }),
      list: () => this.request('GET', '/api/v1/pay/transactions'),
    };

    this.paymentLinks = {
      create: (params) => this.request('POST', '/api/v1/pay/payment-links', params),
      list: () => this.request('GET', '/api/v1/pay/payment-links'),
    };

    this.merchant = {
      getBalance: () => this.request('GET', '/api/v1/pay/balance'),
      listTransactions: () => this.request('GET', '/api/v1/pay/transactions'),
    };

    this.webhooks = {
      verifySignature: ({ rawBody, signature, timestamp, secret, toleranceSeconds = 300 }) => {
        const now = Math.floor(Date.now() / 1000);
        if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > toleranceSeconds) {
          return false;
        }
        const expected = crypto
          .createHmac('sha256', secret)
          .update(`${timestamp}.${rawBody}`, 'utf8')
          .digest('hex');
        const a = Buffer.from(signature, 'utf8');
        const b = Buffer.from(expected, 'utf8');
        return a.length === b.length && crypto.timingSafeEqual(a, b);
      },
      constructEvent: <T = Record<string, unknown>>(params: {
        rawBody: string;
        signature: string;
        timestamp: number;
        secret: string;
        toleranceSeconds?: number;
      }): T => {
        if (!this.webhooks.verifySignature(params)) {
          throw new OttuneError('INVALID_WEBHOOK_SIGNATURE', 'Webhook signature or timestamp invalid', 401);
        }
        return JSON.parse(params.rawBody) as T;
      },
    };

    this.connect = {
      listProviders: () => this.request('GET', '/api/connect/providers'),
      getProviderCapabilities: (providerId) =>
        this.request('GET', `/api/connect/providers/${encodeURIComponent(providerId)}`),
      getPricing: (modelId) =>
        this.request(
          'GET',
          modelId ? `/api/connect/pricing?modelId=${encodeURIComponent(modelId)}` : '/api/connect/pricing',
        ),
    };
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    options?: { idempotencyKey?: string },
  ): Promise<T> {
    const canRetry = method === 'GET' || Boolean(options?.idempotencyKey);
    const attempts = canRetry ? this.maxRetries + 1 : 1;

    let lastErr: unknown;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.apiKey}`,
            ...(options?.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        clearTimeout(timer);

        const json = (await res.json()) as ApiEnvelope<T>;
        if (!res.ok || !json.ok) {
          throw new OttuneError(
            json.error?.code || `HTTP_${res.status}`,
            json.error?.message || 'Request failed',
            res.status,
            json.error?.details,
          );
        }
        return json.data as T;
      } catch (err) {
        clearTimeout(timer);
        lastErr = err;
        if (err instanceof OttuneError && err.status < 500) {
          throw err;
        }
        if (attempt === attempts) {
          if (err instanceof OttuneError) throw err;
          throw new OttuneError(
            'NETWORK_ERROR',
            err instanceof Error ? err.message : 'Network or timeout error',
            0,
          );
        }
      }
    }
    throw lastErr;
  }
}
