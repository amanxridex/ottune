import crypto from 'node:crypto';
import type {
  ConnectIntegrationStatus,
  ConnectPriceSourceType,
  ConnectSettlementStatus,
  ProviderAdapter,
  ProviderAdapterCapabilities,
} from '@/lib/connect/types';

/**
 * Parses OpenRouter's official public model pricing strings (USD per token) into
 * integer micro-USD per 1,000,000 tokens without floating-point drift.
 */
export function parseUsdPerTokenToPer1mMicroUsd(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return 0;
  const [intPart, fracPart = ''] = trimmed.split('.');
  // 1 token price * 1_000_000 tokens * 1_000_000 microUSD = * 10^12
  const fracPadded = (fracPart + '000000000000').slice(0, 12);
  const total = BigInt(intPart) * 1_000_000_000_000n + BigInt(fracPadded);
  return Number(total);
}

/**
 * OpenRouter Adapter
 * - Official model/pricing catalog endpoint: https://openrouter.ai/api/v1/models
 * - Optional authorized balance lookup when OPENROUTER_API_KEY is configured
 * - Direct external account credit deposits are NOT supported (marked explicitly false)
 * - Sandbox allocation simulations are clearly tagged SANDBOX_SIM
 */
export class OpenRouterAdapter implements ProviderAdapter {
  readonly providerId = 'openrouter';
  readonly displayName = 'OpenRouter';

  private get apiKey(): string | undefined {
    return process.env.OPENROUTER_API_KEY?.trim() || undefined;
  }

  getCapabilities(): ProviderAdapterCapabilities {
    return {
      listModels: true,
      syncPricing: true,
      lookupBalance: Boolean(this.apiKey),
      directAccountDeposit: false, // Official partner funding API not available without commercial agreement
      sandboxRedemption: true,
      liveAuthorizedRedemption: false,
    };
  }

  async getModels() {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://openrouter.ai/api/v1/models', {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      clearTimeout(timeout);
      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{
            id: string;
            name?: string;
            context_length?: number;
            pricing?: { prompt?: string; completion?: string; input_cache_read?: string };
          }>;
        };
        const items = (json.data ?? [])
          .filter((m) => m.id && m.pricing?.prompt && m.pricing?.completion)
          .slice(0, 25)
          .map((m) => ({
            modelSlug: m.id,
            displayName: m.name || m.id,
            modality: 'TEXT',
            contextWindowTokens: m.context_length ?? null,
            inputPricePer1mMicroUsd: parseUsdPerTokenToPer1mMicroUsd(m.pricing?.prompt),
            outputPricePer1mMicroUsd: parseUsdPerTokenToPer1mMicroUsd(m.pricing?.completion),
            cachedInputPricePer1mMicroUsd: m.pricing?.input_cache_read
              ? parseUsdPerTokenToPer1mMicroUsd(m.pricing.input_cache_read)
              : null,
            sourceType: 'OFFICIAL_API' as ConnectPriceSourceType,
            sourceUrl: 'https://openrouter.ai/api/v1/models',
          }))
          .filter((m) => m.inputPricePer1mMicroUsd > 0 && m.outputPricePer1mMicroUsd > 0);
        if (items.length > 0) return items;
      }
    } catch {
      // Fall back to empty array so caller preserves existing snapshots without inventing prices
    }
    return [];
  }

  async getPricing() {
    return {
      available: true,
      source: 'https://openrouter.ai/api/v1/models',
      notes: 'Uses OpenRouter official public models API when reachable; otherwise requires admin import.',
    };
  }

  async getBalance() {
    if (!this.apiKey) {
      return {
        available: false,
        balanceMicroUsd: null,
        source: 'OPENROUTER_API_KEY not configured',
      };
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://openrouter.ai/api/v1/credits', {
        signal: controller.signal,
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      clearTimeout(timeout);
      if (!res.ok) {
        return { available: false, balanceMicroUsd: null, source: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as {
        data?: { total_credits?: number; total_usage?: number };
      };
      const remaining = (json.data?.total_credits ?? 0) - (json.data?.total_usage ?? 0);
      return {
        available: true,
        balanceMicroUsd: Math.max(0, Math.round(remaining * 1_000_000)),
        source: 'https://openrouter.ai/api/v1/credits',
      };
    } catch {
      return { available: false, balanceMicroUsd: null, source: 'NETWORK_ERROR' };
    }
  }

  async verifyConnection(): Promise<{
    status: ConnectIntegrationStatus;
    verified: boolean;
    details: string;
  }> {
    if (this.apiKey) {
      const bal = await this.getBalance();
      if (bal.available) {
        return {
          status: 'READ_ONLY',
          verified: true,
          details: 'Authorized read-only credits API verified. Direct external funding remains unsupported.',
        };
      }
    }
    return {
      status: 'SANDBOX',
      verified: false,
      details: 'Sandbox allocation mode active. Direct external OpenRouter account deposits are not supported.',
    };
  }

  async createRedemptionQuote() {
    return {
      supported: true,
    };
  }

  async executeAuthorizedRedemption(params: {
    allocationRef: string;
    providerBudgetMicroUsd: number;
    modelSlug: string | null;
    sandboxMode: boolean;
  }) {
    if (!params.sandboxMode) {
      return {
        outcome: 'FAILED' as const,
        externalReference: null,
        message: 'Live external OpenRouter credit deposits are not authorized in V1.',
      };
    }
    return {
      outcome: 'SETTLED' as const,
      externalReference: `OR-SBX-${crypto.randomBytes(5).toString('hex').toUpperCase()}`,
      message: `Sandbox allocation simulated for ${params.modelSlug || 'openrouter'} (${params.allocationRef}).`,
    };
  }

  async getSettlementStatus(externalReference: string): Promise<{
    status: ConnectSettlementStatus;
    details: string;
  }> {
    return {
      status: externalReference.startsWith('OR-SBX-') ? 'SETTLED' : 'RECONCILIATION_REQUIRED',
      details: 'Sandbox reference verified locally.',
    };
  }

  async reconcileSettlement(externalReference: string) {
    return {
      matched: externalReference.startsWith('OR-SBX-'),
      details: 'Sandbox settlement record reconciled locally.',
    };
  }
}

/**
 * Unconfigured / awaiting commercial agreement adapter for external providers.
 * Never fabricates balances, pricing, or fake transfers.
 */
export class UnavailableProviderAdapter implements ProviderAdapter {
  constructor(
    public readonly providerId: string,
    public readonly displayName: string,
    private readonly docsUrl: string,
  ) {}

  getCapabilities(): ProviderAdapterCapabilities {
    return {
      listModels: false,
      syncPricing: false,
      lookupBalance: false,
      directAccountDeposit: false,
      sandboxRedemption: false,
      liveAuthorizedRedemption: false,
    };
  }

  async getModels() {
    return [];
  }

  async getPricing() {
    return {
      available: false,
      source: this.docsUrl,
      notes: 'No automated pricing API configured. Supports verified administrative pricing import.',
    };
  }

  async getBalance() {
    return {
      available: false,
      balanceMicroUsd: null,
      source: 'UNAVAILABLE',
    };
  }

  async verifyConnection() {
    return {
      status: 'UNAVAILABLE' as ConnectIntegrationStatus,
      verified: false,
      details: `${this.displayName} awaits an authorized commercial settlement agreement.`,
    };
  }

  async createRedemptionQuote() {
    return {
      supported: false,
      reason: `${this.displayName} does not yet have an authorized redemption integration.`,
    };
  }

  async executeAuthorizedRedemption() {
    return {
      outcome: 'FAILED' as const,
      externalReference: null,
      message: `${this.displayName} external transfer is unsupported.`,
    };
  }

  async getSettlementStatus(): Promise<{ status: ConnectSettlementStatus; details: string }> {
    return {
      status: 'FAILED',
      details: `${this.displayName} settlement not supported.`,
    };
  }

  async reconcileSettlement() {
    return {
      matched: false,
      details: `${this.displayName} not integrated.`,
    };
  }
}

const ADAPTER_REGISTRY: Record<string, ProviderAdapter> = {
  openrouter: new OpenRouterAdapter(),
  openai: new UnavailableProviderAdapter('openai', 'OpenAI', 'https://openai.com/api/pricing/'),
  'google-gemini': new UnavailableProviderAdapter('google-gemini', 'Google Gemini', 'https://ai.google.dev/gemini-api/docs/pricing'),
  anthropic: new UnavailableProviderAdapter('anthropic', 'Anthropic', 'https://docs.anthropic.com/en/docs/about-claude/pricing'),
  xai: new UnavailableProviderAdapter('xai', 'xAI', 'https://docs.x.ai/docs/models'),
  deepseek: new UnavailableProviderAdapter('deepseek', 'DeepSeek', 'https://api-docs.deepseek.com/quick_start/pricing'),
};

export function getProviderAdapter(providerId: string): ProviderAdapter | null {
  return ADAPTER_REGISTRY[providerId] ?? null;
}

export function listRegisteredAdapters(): ProviderAdapter[] {
  return Object.values(ADAPTER_REGISTRY);
}
