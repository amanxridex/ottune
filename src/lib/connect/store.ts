import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashRequestPayload } from '@/lib/crypto';
import { getLedgerStore, type OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import { getProviderAdapter } from '@/lib/connect/adapters';
import {
  CONNECT_FEE_CONFIG,
  SANDBOX_OTT_DENOMINATION,
  computeSustainableConversionQuote,
} from '@/lib/connect/pricing-engine';
import type {
  ConnectAllocation,
  ConnectAllocationState,
  ConnectConversionQuote,
  ConnectEnvironment,
  ConnectFxRate,
  ConnectModelRecord,
  ConnectPriceSnapshot,
  ConnectPriceSourceType,
  ConnectProviderRecord,
  ConnectReconciliationReport,
  ConnectReserveRecord,
  ConnectSettlement,
  ConnectUsageType,
  ProviderAdapter,
} from '@/lib/connect/types';

function nowIso(): string {
  return new Date().toISOString();
}

function genRef(prefix: 'QTE' | 'ALC' | 'CST' | 'CJN' | 'CTX'): string {
  const rand = crypto.randomBytes(5).toString('hex').toUpperCase();
  const ts = Date.now().toString(36).toUpperCase();
  return `${prefix}-${ts}-${rand}`;
}

export class ConnectError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
  ) {
    super(message);
    this.name = 'ConnectError';
  }
}

export class OttuneConnectStore {
  private readonly ledger: OttuneLedgerStore;
  private readonly db: DatabaseSync;

  constructor(ledger?: OttuneLedgerStore) {
    this.ledger = ledger ?? getLedgerStore();
    this.db = this.ledger.getDatabase();
    this.initSchema();
    this.seedDefaults();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS connect_providers (
        id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        website_url TEXT NOT NULL,
        docs_url TEXT NOT NULL,
        pricing_docs_url TEXT NOT NULL DEFAULT '',
        integration_methods TEXT NOT NULL DEFAULT '[]',
        integration_status TEXT NOT NULL DEFAULT 'UNAVAILABLE' CHECK (integration_status IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')),
        pricing_sync_status TEXT NOT NULL DEFAULT 'PENDING' CHECK (pricing_sync_status IN ('PENDING', 'SYNCED', 'STALE', 'ERROR', 'MANUAL_IMPORT')),
        supported_currencies TEXT NOT NULL DEFAULT '["USD"]',
        settlement_capabilities TEXT NOT NULL DEFAULT '{}',
        credit_deposit_supported INTEGER NOT NULL DEFAULT 0,
        transfer_restrictions TEXT NOT NULL DEFAULT '',
        verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED' CHECK (verification_status IN ('UNVERIFIED', 'DOCUMENTED_ONLY', 'VERIFIED_READ_ONLY', 'VERIFIED_AUTHORIZED')),
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        redemption_enabled INTEGER NOT NULL DEFAULT 0,
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_provider_capabilities (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE CASCADE,
        capability_key TEXT NOT NULL,
        supported INTEGER NOT NULL DEFAULT 0,
        mode TEXT NOT NULL DEFAULT 'UNAVAILABLE' CHECK (mode IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')),
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        UNIQUE(provider_id, capability_key)
      );

      CREATE TABLE IF NOT EXISTS connect_models (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        model_slug TEXT NOT NULL,
        display_name TEXT NOT NULL,
        modality TEXT NOT NULL DEFAULT 'TEXT',
        context_window_tokens INTEGER,
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DEPRECATED', 'UNAVAILABLE')),
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider_id, model_slug)
      );

      CREATE TABLE IF NOT EXISTS connect_price_snapshots (
        id TEXT PRIMARY KEY,
        snapshot_version TEXT NOT NULL,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        model_id TEXT NOT NULL REFERENCES connect_models(id) ON DELETE RESTRICT,
        source_type TEXT NOT NULL CHECK (source_type IN ('OFFICIAL_API', 'ADMIN_IMPORT', 'SANDBOX_REFERENCE')),
        source_url TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'USD',
        input_price_per_1m_micro_usd INTEGER NOT NULL CHECK (input_price_per_1m_micro_usd >= 0),
        output_price_per_1m_micro_usd INTEGER NOT NULL CHECK (output_price_per_1m_micro_usd >= 0),
        cached_input_price_per_1m_micro_usd INTEGER,
        reasoning_price_per_1m_micro_usd INTEGER,
        context_tier_threshold_tokens INTEGER,
        context_tier_input_micro_usd INTEGER,
        context_tier_output_micro_usd INTEGER,
        tool_call_fee_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (tool_call_fee_micro_usd >= 0),
        image_unit_price_micro_usd INTEGER,
        audio_minute_price_micro_usd INTEGER,
        batch_discount_bps INTEGER NOT NULL DEFAULT 0 CHECK (batch_discount_bps >= 0 AND batch_discount_bps <= 10000),
        provider_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (provider_fee_bps >= 0 AND provider_fee_bps <= 5000),
        verified INTEGER NOT NULL DEFAULT 0,
        valid_from TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_fx_rates (
        id TEXT PRIMARY KEY,
        base_currency TEXT NOT NULL,
        quote_currency TEXT NOT NULL,
        rate_scaled INTEGER NOT NULL CHECK (rate_scaled > 0),
        scale INTEGER NOT NULL DEFAULT 10000 CHECK (scale > 0),
        spread_bps INTEGER NOT NULL DEFAULT 150 CHECK (spread_bps >= 0 AND spread_bps <= 2000),
        source TEXT NOT NULL,
        valid_from TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_conversion_quotes (
        id TEXT PRIMARY KEY,
        quote_reference TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        model_id TEXT REFERENCES connect_models(id) ON DELETE RESTRICT,
        price_snapshot_id TEXT NOT NULL REFERENCES connect_price_snapshots(id) ON DELETE RESTRICT,
        fx_rate_id TEXT REFERENCES connect_fx_rates(id) ON DELETE RESTRICT,
        asset_id TEXT NOT NULL DEFAULT 'OTT_SANDBOX',
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        redemption_method TEXT NOT NULL,
        usage_type TEXT NOT NULL DEFAULT 'STANDARD',
        credits_amount INTEGER NOT NULL CHECK (credits_amount > 0),
        redemption_value_minor_inr INTEGER NOT NULL CHECK (redemption_value_minor_inr > 0),
        provider_budget_micro_usd INTEGER NOT NULL CHECK (provider_budget_micro_usd > 0),
        estimated_provider_cost_micro_usd INTEGER NOT NULL,
        processing_fee_micro_usd INTEGER NOT NULL,
        fx_cost_micro_usd INTEGER NOT NULL,
        risk_buffer_micro_usd INTEGER NOT NULL,
        platform_margin_micro_usd INTEGER NOT NULL,
        estimated_input_tokens INTEGER NOT NULL CHECK (estimated_input_tokens >= 0),
        estimated_output_tokens INTEGER NOT NULL CHECK (estimated_output_tokens >= 0),
        restrictions TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'USED', 'EXPIRED', 'REJECTED')),
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        CHECK (provider_budget_micro_usd >= estimated_provider_cost_micro_usd + processing_fee_micro_usd + fx_cost_micro_usd + risk_buffer_micro_usd + platform_margin_micro_usd)
      );

      CREATE TABLE IF NOT EXISTS connect_connections (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        status TEXT NOT NULL DEFAULT 'UNAVAILABLE' CHECK (status IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')),
        external_account_ref TEXT NOT NULL DEFAULT '',
        last_verified_at TEXT,
        last_known_balance_micro_usd INTEGER,
        balance_source TEXT NOT NULL DEFAULT 'NONE',
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider_id, environment)
      );

      CREATE TABLE IF NOT EXISTS connect_allocations (
        id TEXT PRIMARY KEY,
        allocation_reference TEXT NOT NULL UNIQUE,
        quote_id TEXT NOT NULL REFERENCES connect_conversion_quotes(id) ON DELETE RESTRICT,
        user_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT,
        wallet_id TEXT NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        model_id TEXT REFERENCES connect_models(id) ON DELETE RESTRICT,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        redemption_method TEXT NOT NULL,
        credits_amount INTEGER NOT NULL CHECK (credits_amount > 0),
        provider_budget_micro_usd INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'RESERVED' CHECK (state IN ('QUOTED', 'RESERVED', 'SUBMITTED', 'PROCESSING', 'SETTLED', 'FAILED', 'REVERSAL_PENDING', 'REVERSED', 'RECONCILIATION_REQUIRED')),
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL DEFAULT '',
        lock_journal_id TEXT REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        external_settlement_ref TEXT,
        failure_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS connect_settlements (
        id TEXT PRIMARY KEY,
        settlement_reference TEXT NOT NULL UNIQUE,
        allocation_id TEXT NOT NULL UNIQUE REFERENCES connect_allocations(id) ON DELETE RESTRICT,
        provider_id TEXT NOT NULL REFERENCES connect_providers(id) ON DELETE RESTRICT,
        environment TEXT NOT NULL DEFAULT 'SANDBOX' CHECK (environment IN ('SANDBOX', 'LIVE')),
        settlement_mode TEXT NOT NULL CHECK (settlement_mode IN ('SANDBOX_SIM', 'AUTHORIZED_LIVE')),
        settlement_journal_id TEXT REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        reversal_journal_id TEXT REFERENCES ledger_journals(id) ON DELETE RESTRICT,
        wallet_transaction_id TEXT REFERENCES transactions(id) ON DELETE RESTRICT,
        external_reference TEXT,
        status TEXT NOT NULL CHECK (status IN ('SETTLED', 'FAILED', 'REVERSED', 'RECONCILIATION_REQUIRED', 'PROCESSING')),
        details TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_settlement_events (
        id TEXT PRIMARY KEY,
        allocation_id TEXT NOT NULL REFERENCES connect_allocations(id) ON DELETE RESTRICT,
        settlement_id TEXT REFERENCES connect_settlements(id) ON DELETE RESTRICT,
        event_type TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT NOT NULL,
        provider_event_id TEXT UNIQUE,
        payload TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_provider_reserves (
        id TEXT PRIMARY KEY,
        environment TEXT NOT NULL CHECK (environment IN ('SANDBOX', 'LIVE')),
        currency TEXT NOT NULL,
        provider_id TEXT REFERENCES connect_providers(id) ON DELETE RESTRICT,
        verified_reserve_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (verified_reserve_micro_usd >= 0),
        reserved_obligation_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (reserved_obligation_micro_usd >= 0),
        settled_obligation_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (settled_obligation_micro_usd >= 0),
        platform_fee_revenue_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_revenue_micro_usd >= 0),
        unreconciled_obligation_micro_usd INTEGER NOT NULL DEFAULT 0 CHECK (unreconciled_obligation_micro_usd >= 0),
        max_exposure_micro_usd INTEGER NOT NULL DEFAULT 1000000000,
        redemptions_suspended INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        UNIQUE(environment, currency, provider_id)
      );

      CREATE TABLE IF NOT EXISTS connect_reconciliation_runs (
        id TEXT PRIMARY KEY,
        environment TEXT NOT NULL DEFAULT 'SANDBOX',
        status TEXT NOT NULL CHECK (status IN ('BALANCED', 'DISCREPANCY')),
        outstanding_credits INTEGER NOT NULL DEFAULT 0,
        escrow_credits_ledger INTEGER NOT NULL DEFAULT 0,
        verified_reserve_micro_usd INTEGER NOT NULL DEFAULT 0,
        reserved_obligation_micro_usd INTEGER NOT NULL DEFAULT 0,
        unreconciled_count INTEGER NOT NULL DEFAULT 0,
        discrepancy_details TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS connect_audit_logs (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES profiles(id) ON DELETE SET NULL,
        provider_id TEXT REFERENCES connect_providers(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        resource_type TEXT NOT NULL,
        resource_id TEXT NOT NULL DEFAULT '',
        severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
        metadata TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_connect_price_no_update
      BEFORE UPDATE ON connect_price_snapshots
      BEGIN SELECT RAISE(ABORT, 'Connect price snapshots are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_connect_price_no_delete
      BEFORE DELETE ON connect_price_snapshots
      BEGIN SELECT RAISE(ABORT, 'Connect price snapshots are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_connect_events_no_update
      BEFORE UPDATE ON connect_settlement_events
      BEGIN SELECT RAISE(ABORT, 'Connect settlement events are immutable'); END;

      CREATE TRIGGER IF NOT EXISTS trg_connect_events_no_delete
      BEFORE DELETE ON connect_settlement_events
      BEGIN SELECT RAISE(ABORT, 'Connect settlement events are immutable'); END;
    `);
  }

  private seedDefaults(): void {
    const ts = nowIso();
    const oneDayLater = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

    // Ensure system ledger accounts exist
    const insSys = this.db.prepare(
      `INSERT OR IGNORE INTO ledger_accounts (id, account_code, account_type, currency, created_at)
       VALUES (?, ?, ?, 'OTT_CREDIT', ?)`,
    );
    insSys.run(crypto.randomUUID(), 'SYS:CONNECT_ESCROW', 'SYSTEM_ESCROW', ts);
    insSys.run(crypto.randomUUID(), 'SYS:CONNECT_SETTLED', 'SYSTEM_REFUND', ts);

    const providers = [
      {
        id: 'openrouter',
        displayName: 'OpenRouter',
        websiteUrl: 'https://openrouter.ai',
        docsUrl: 'https://openrouter.ai/docs',
        pricingDocsUrl: 'https://openrouter.ai/api/v1/models',
        methods: ['MODEL_CATALOG_API', 'SANDBOX_ALLOCATION'],
        status: 'SANDBOX',
        syncStatus: 'MANUAL_IMPORT',
        depositSupported: 0,
        restrictions:
          'Direct external OpenRouter account credit deposits are NOT supported without an official partner agreement. Sandbox allocations only simulate entitlement accounting.',
        verification: 'DOCUMENTED_ONLY',
        env: 'SANDBOX',
        redemptionEnabled: 1,
      },
      {
        id: 'openai',
        displayName: 'OpenAI',
        websiteUrl: 'https://openai.com',
        docsUrl: 'https://platform.openai.com/docs',
        pricingDocsUrl: 'https://openai.com/api/pricing/',
        methods: ['ADMIN_PRICING_IMPORT'],
        status: 'UNAVAILABLE',
        syncStatus: 'PENDING',
        depositSupported: 0,
        restrictions: 'Awaiting authorized commercial settlement agreement. External transfers unavailable.',
        verification: 'DOCUMENTED_ONLY',
        env: 'LIVE',
        redemptionEnabled: 0,
      },
      {
        id: 'google-gemini',
        displayName: 'Google Gemini',
        websiteUrl: 'https://ai.google.dev',
        docsUrl: 'https://ai.google.dev/gemini-api/docs',
        pricingDocsUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
        methods: ['ADMIN_PRICING_IMPORT'],
        status: 'UNAVAILABLE',
        syncStatus: 'PENDING',
        depositSupported: 0,
        restrictions: 'Awaiting authorized commercial settlement agreement. External transfers unavailable.',
        verification: 'DOCUMENTED_ONLY',
        env: 'LIVE',
        redemptionEnabled: 0,
      },
      {
        id: 'anthropic',
        displayName: 'Anthropic',
        websiteUrl: 'https://www.anthropic.com',
        docsUrl: 'https://docs.anthropic.com',
        pricingDocsUrl: 'https://docs.anthropic.com/en/docs/about-claude/pricing',
        methods: ['ADMIN_PRICING_IMPORT'],
        status: 'UNAVAILABLE',
        syncStatus: 'PENDING',
        depositSupported: 0,
        restrictions: 'Awaiting authorized commercial settlement agreement. External transfers unavailable.',
        verification: 'DOCUMENTED_ONLY',
        env: 'LIVE',
        redemptionEnabled: 0,
      },
      {
        id: 'xai',
        displayName: 'xAI',
        websiteUrl: 'https://x.ai',
        docsUrl: 'https://docs.x.ai',
        pricingDocsUrl: 'https://docs.x.ai/docs/models',
        methods: ['ADMIN_PRICING_IMPORT'],
        status: 'UNAVAILABLE',
        syncStatus: 'PENDING',
        depositSupported: 0,
        restrictions: 'Awaiting authorized commercial settlement agreement. External transfers unavailable.',
        verification: 'DOCUMENTED_ONLY',
        env: 'LIVE',
        redemptionEnabled: 0,
      },
      {
        id: 'deepseek',
        displayName: 'DeepSeek',
        websiteUrl: 'https://www.deepseek.com',
        docsUrl: 'https://api-docs.deepseek.com',
        pricingDocsUrl: 'https://api-docs.deepseek.com/quick_start/pricing',
        methods: ['ADMIN_PRICING_IMPORT'],
        status: 'UNAVAILABLE',
        syncStatus: 'PENDING',
        depositSupported: 0,
        restrictions: 'Awaiting authorized commercial settlement agreement. External transfers unavailable.',
        verification: 'DOCUMENTED_ONLY',
        env: 'LIVE',
        redemptionEnabled: 0,
      },
    ];

    const insProv = this.db.prepare(
      `INSERT OR IGNORE INTO connect_providers (
         id, display_name, website_url, docs_url, pricing_docs_url,
         integration_methods, integration_status, pricing_sync_status,
         supported_currencies, settlement_capabilities, credit_deposit_supported,
         transfer_restrictions, verification_status, environment, redemption_enabled,
         metadata, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '["USD"]', '{}', ?, ?, ?, ?, ?, '{}', ?, ?)`,
    );

    const insCap = this.db.prepare(
      `INSERT OR IGNORE INTO connect_provider_capabilities (id, provider_id, capability_key, supported, mode, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const insConn = this.db.prepare(
      `INSERT OR IGNORE INTO connect_connections (id, provider_id, environment, status, external_account_ref, balance_source, created_at, updated_at)
       VALUES (?, ?, ?, ?, '', 'NONE', ?, ?)`,
    );

    for (const p of providers) {
      insProv.run(
        p.id,
        p.displayName,
        p.websiteUrl,
        p.docsUrl,
        p.pricingDocsUrl,
        JSON.stringify(p.methods),
        p.status,
        p.syncStatus,
        p.depositSupported,
        p.restrictions,
        p.verification,
        p.env,
        p.redemptionEnabled,
        ts,
        ts,
      );
      insConn.run(crypto.randomUUID(), p.id, p.env, p.status, ts, ts);

      const isOR = p.id === 'openrouter';
      const caps: Array<[string, number, string, string]> = [
        ['MODEL_CATALOG_SYNC', isOR ? 1 : 0, isOR ? 'READ_ONLY' : 'UNAVAILABLE', isOR ? 'Public /api/v1/models endpoint' : 'Requires admin import'],
        ['BALANCE_LOOKUP', isOR ? 1 : 0, isOR ? 'READ_ONLY' : 'UNAVAILABLE', isOR ? 'Requires OPENROUTER_API_KEY' : 'Not configured'],
        ['DIRECT_ACCOUNT_DEPOSIT', 0, 'UNAVAILABLE', 'No official direct funding API available'],
        ['SANDBOX_REDEMPTION', isOR ? 1 : 0, isOR ? 'SANDBOX' : 'UNAVAILABLE', isOR ? 'Simulated internal allocation only' : 'Disabled'],
        ['LIVE_REDEMPTION', 0, 'UNAVAILABLE', 'Awaiting commercial agreement & verified live backing'],
      ];
      for (const [key, sup, mode, notes] of caps) {
        insCap.run(crypto.randomUUID(), p.id, key, sup, mode, notes, ts);
      }
    }

    // Seed sandbox FX rate (1 USD = 85.00 INR = 8500 paise, scale = 10000 -> 85000000)
    const fxExists = this.db.prepare(`SELECT COUNT(*) AS c FROM connect_fx_rates`).get() as { c: number };
    if (Number(fxExists.c) === 0) {
      this.db
        .prepare(
          `INSERT INTO connect_fx_rates (id, base_currency, quote_currency, rate_scaled, scale, spread_bps, source, valid_from, expires_at, created_at)
           VALUES (?, 'USD', 'INR', 85000000, 10000, 150, 'SANDBOX_REFERENCE_FX', ?, ?, ?)`,
        )
        .run('fx-usd-inr-sandbox', ts, oneDayLater, ts);
    }

    // Seed sandbox-isolated reserve (USD $100.00 simulated) and locked LIVE reserve ($0, suspended)
    this.db
      .prepare(
        `INSERT OR IGNORE INTO connect_provider_reserves (
           id, environment, currency, provider_id, verified_reserve_micro_usd,
           reserved_obligation_micro_usd, settled_obligation_micro_usd,
           platform_fee_revenue_micro_usd, unreconciled_obligation_micro_usd,
           max_exposure_micro_usd, redemptions_suspended, updated_at
         ) VALUES (?, 'SANDBOX', 'USD', 'openrouter', 100000000, 0, 0, 0, 0, 1000000000, 0, ?)`,
      )
      .run('res-sandbox-openrouter', ts);

    this.db
      .prepare(
        `INSERT OR IGNORE INTO connect_provider_reserves (
           id, environment, currency, provider_id, verified_reserve_micro_usd,
           reserved_obligation_micro_usd, settled_obligation_micro_usd,
           platform_fee_revenue_micro_usd, unreconciled_obligation_micro_usd,
           max_exposure_micro_usd, redemptions_suspended, updated_at
         ) VALUES (?, 'LIVE', 'USD', 'openrouter', 0, 0, 0, 0, 0, 0, 1, ?)`,
      )
      .run('res-live-openrouter', ts);

    // Seed sandbox reference models for OpenRouter (explicitly tagged SANDBOX_REFERENCE)
    const modelExists = this.db
      .prepare(`SELECT COUNT(*) AS c FROM connect_models`)
      .get() as { c: number };
    if (Number(modelExists.c) === 0) {
      const refModels: Array<{
        id: string;
        providerId: string;
        slug: string;
        name: string;
        ctx: number;
        inMicro: number;
        outMicro: number;
        cachedMicro: number | null;
        reasoningMicro: number | null;
      }> = [
        {
          id: 'or-sandbox-economy',
          providerId: 'openrouter',
          slug: 'sandbox/economy-text',
          name: 'Sandbox Economy Text (Ref)',
          ctx: 128000,
          inMicro: 150_000, // $0.15 / 1M input
          outMicro: 600_000, // $0.60 / 1M output
          cachedMicro: 75_000,
          reasoningMicro: null,
        },
        {
          id: 'or-sandbox-frontier',
          providerId: 'openrouter',
          slug: 'sandbox/frontier-reasoning',
          name: 'Sandbox Frontier Reasoning (Ref)',
          ctx: 200000,
          inMicro: 3_000_000, // $3.00 / 1M input
          outMicro: 15_000_000, // $15.00 / 1M output
          cachedMicro: 300_000,
          reasoningMicro: 15_000_000,
        },
      ];

      const insModel = this.db.prepare(
        `INSERT INTO connect_models (id, provider_id, model_slug, display_name, modality, context_window_tokens, status, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'TEXT', ?, 'ACTIVE', '{"referenceOnly":true}', ?, ?)`,
      );
      const insSnap = this.db.prepare(
        `INSERT INTO connect_price_snapshots (
           id, snapshot_version, provider_id, model_id, source_type, source_url, currency,
           input_price_per_1m_micro_usd, output_price_per_1m_micro_usd,
           cached_input_price_per_1m_micro_usd, reasoning_price_per_1m_micro_usd,
           tool_call_fee_micro_usd, batch_discount_bps, provider_fee_bps,
           verified, valid_from, expires_at, created_at
         ) VALUES (?, 'v1-sandbox-ref', ?, ?, 'SANDBOX_REFERENCE', 'https://openrouter.ai/api/v1/models', 'USD', ?, ?, ?, ?, 0, 5000, 0, 1, ?, ?, ?)`,
      );
      for (const m of refModels) {
        insModel.run(m.id, m.providerId, m.slug, m.name, m.ctx, ts, ts);
        insSnap.run(
          `snap-${m.id}-v1`,
          m.providerId,
          m.id,
          m.inMicro,
          m.outMicro,
          m.cachedMicro,
          m.reasoningMicro,
          ts,
          oneDayLater,
          ts,
        );
      }
    }
  }

  private getSystemAccountId(code: string): string {
    const row = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE account_code = ?')
      .get(code) as { id: string } | undefined;
    if (!row) throw new Error(`System ledger account missing: ${code}`);
    return row.id;
  }

  private getCreditAccountId(walletDbId: string): string {
    const row = this.db
      .prepare('SELECT id FROM ledger_accounts WHERE wallet_id = ? AND account_type = ?')
      .get(walletDbId, 'USER_ASSET') as { id: string } | undefined;
    if (!row) throw new Error(`Wallet ledger account missing for ${walletDbId}`);
    return row.id;
  }

  private getAccountBalance(accountId: string): number {
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount ELSE 0 END), 0) -
           COALESCE(SUM(CASE WHEN direction = 'DEBIT' THEN amount ELSE 0 END), 0) AS bal
         FROM ledger_entries WHERE account_id = ?`,
      )
      .get(accountId) as { bal: number };
    return Number(row.bal);
  }

  private createJournal(params: {
    journalType:
      | 'CONNECT_ESCROW_LOCK'
      | 'CONNECT_ESCROW_RELEASE'
      | 'CONNECT_SETTLEMENT'
      | 'CONNECT_REVERSAL';
    description: string;
    metadata?: Record<string, unknown>;
    lines: Array<{ accountId: string; direction: 'DEBIT' | 'CREDIT'; amount: number }>;
  }): string {
    const debitSum = params.lines.filter((l) => l.direction === 'DEBIT').reduce((s, l) => s + l.amount, 0);
    const creditSum = params.lines.filter((l) => l.direction === 'CREDIT').reduce((s, l) => s + l.amount, 0);
    if (debitSum !== creditSum || debitSum <= 0) {
      throw new Error(`Unbalanced connect journal: debit=${debitSum} credit=${creditSum}`);
    }
    const id = crypto.randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO ledger_journals (id, reference, journal_type, description, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, genRef('CJN'), params.journalType, params.description, JSON.stringify(params.metadata ?? {}), ts);
    const ins = this.db.prepare(
      `INSERT INTO ledger_entries (id, journal_id, account_id, direction, amount, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    for (const l of params.lines) {
      ins.run(crypto.randomUUID(), id, l.accountId, l.direction, l.amount, ts);
    }
    return id;
  }

  private recordEvent(params: {
    allocationId: string;
    settlementId?: string | null;
    eventType: string;
    fromState: string | null;
    toState: string;
    providerEventId?: string | null;
    payload?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO connect_settlement_events (id, allocation_id, settlement_id, event_type, from_state, to_state, provider_event_id, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.allocationId,
        params.settlementId ?? null,
        params.eventType,
        params.fromState,
        params.toState,
        params.providerEventId ?? null,
        JSON.stringify(params.payload ?? {}),
        nowIso(),
      );
  }

  private audit(params: {
    userId?: string | null;
    providerId?: string | null;
    action: string;
    resourceType: string;
    resourceId?: string;
    severity?: 'INFO' | 'WARNING' | 'CRITICAL';
    metadata?: Record<string, unknown>;
  }): void {
    this.db
      .prepare(
        `INSERT INTO connect_audit_logs (id, user_id, provider_id, action, resource_type, resource_id, severity, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        crypto.randomUUID(),
        params.userId ?? null,
        params.providerId ?? null,
        params.action,
        params.resourceType,
        params.resourceId ?? '',
        params.severity ?? 'INFO',
        JSON.stringify(params.metadata ?? {}),
        nowIso(),
      );
  }

  getDenomination() {
    return SANDBOX_OTT_DENOMINATION;
  }

  listProviders(): ConnectProviderRecord[] {
    const rows = this.db
      .prepare(
        `SELECT p.*, c.last_verified_at, c.last_known_balance_micro_usd, c.balance_source
         FROM connect_providers p
         LEFT JOIN connect_connections c ON c.provider_id = p.id AND c.environment = p.environment
         ORDER BY CASE WHEN p.id = 'openrouter' THEN 0 ELSE 1 END, p.display_name ASC`,
      )
      .all() as Record<string, unknown>[];

    return rows.map((r) => {
      const pid = String(r.id);
      const capRows = this.db
        .prepare(
          `SELECT capability_key, supported, mode, notes FROM connect_provider_capabilities WHERE provider_id = ? ORDER BY capability_key ASC`,
        )
        .all(pid) as Record<string, unknown>[];
      return {
        id: pid,
        displayName: String(r.display_name),
        websiteUrl: String(r.website_url),
        docsUrl: String(r.docs_url),
        pricingDocsUrl: String(r.pricing_docs_url || ''),
        integrationMethods: JSON.parse(String(r.integration_methods || '[]')),
        integrationStatus: String(r.integration_status) as ConnectProviderRecord['integrationStatus'],
        pricingSyncStatus: String(r.pricing_sync_status) as ConnectProviderRecord['pricingSyncStatus'],
        supportedCurrencies: JSON.parse(String(r.supported_currencies || '["USD"]')),
        creditDepositSupported: Boolean(r.credit_deposit_supported),
        transferRestrictions: String(r.transfer_restrictions || ''),
        verificationStatus: String(r.verification_status) as ConnectProviderRecord['verificationStatus'],
        environment: String(r.environment) as ConnectEnvironment,
        redemptionEnabled: Boolean(r.redemption_enabled),
        capabilities: capRows.map((c) => ({
          capabilityKey: String(c.capability_key),
          supported: Boolean(c.supported),
          mode: String(c.mode) as ConnectProviderRecord['integrationStatus'],
          notes: String(c.notes || ''),
        })),
        lastVerifiedAt: r.last_verified_at ? String(r.last_verified_at) : null,
        lastKnownBalanceMicroUsd:
          r.last_known_balance_micro_usd !== null && r.last_known_balance_micro_usd !== undefined
            ? Number(r.last_known_balance_micro_usd)
            : null,
        balanceSource: String(r.balance_source || 'NONE'),
      };
    });
  }

  getProviderById(id: string): ConnectProviderRecord | null {
    return this.listProviders().find((p) => p.id === id) ?? null;
  }

  private mapPriceSnapshot(r: Record<string, unknown>): ConnectPriceSnapshot {
    return {
      id: String(r.id),
      snapshotVersion: String(r.snapshot_version),
      providerId: String(r.provider_id),
      modelId: String(r.model_id),
      sourceType: String(r.source_type) as ConnectPriceSourceType,
      sourceUrl: String(r.source_url || ''),
      currency: String(r.currency),
      inputPricePer1mMicroUsd: Number(r.input_price_per_1m_micro_usd),
      outputPricePer1mMicroUsd: Number(r.output_price_per_1m_micro_usd),
      cachedInputPricePer1mMicroUsd:
        r.cached_input_price_per_1m_micro_usd !== null ? Number(r.cached_input_price_per_1m_micro_usd) : null,
      reasoningPricePer1mMicroUsd:
        r.reasoning_price_per_1m_micro_usd !== null ? Number(r.reasoning_price_per_1m_micro_usd) : null,
      contextTierThresholdTokens:
        r.context_tier_threshold_tokens !== null ? Number(r.context_tier_threshold_tokens) : null,
      contextTierInputMicroUsd:
        r.context_tier_input_micro_usd !== null ? Number(r.context_tier_input_micro_usd) : null,
      contextTierOutputMicroUsd:
        r.context_tier_output_micro_usd !== null ? Number(r.context_tier_output_micro_usd) : null,
      toolCallFeeMicroUsd: Number(r.tool_call_fee_micro_usd),
      imageUnitPriceMicroUsd: r.image_unit_price_micro_usd !== null ? Number(r.image_unit_price_micro_usd) : null,
      audioMinutePriceMicroUsd:
        r.audio_minute_price_micro_usd !== null ? Number(r.audio_minute_price_micro_usd) : null,
      batchDiscountBps: Number(r.batch_discount_bps),
      providerFeeBps: Number(r.provider_fee_bps),
      verified: Boolean(r.verified),
      validFrom: String(r.valid_from),
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    };
  }

  listModels(providerId?: string): ConnectModelRecord[] {
    const rows = providerId
      ? (this.db
          .prepare(`SELECT * FROM connect_models WHERE provider_id = ? ORDER BY display_name ASC`)
          .all(providerId) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM connect_models ORDER BY provider_id ASC, display_name ASC`)
          .all() as Record<string, unknown>[]);

    return rows.map((r) => {
      const modelId = String(r.id);
      const snap = this.db
        .prepare(
          `SELECT * FROM connect_price_snapshots WHERE model_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .get(modelId) as Record<string, unknown> | undefined;
      return {
        id: modelId,
        providerId: String(r.provider_id),
        modelSlug: String(r.model_slug),
        displayName: String(r.display_name),
        modality: String(r.modality),
        contextWindowTokens: r.context_window_tokens !== null ? Number(r.context_window_tokens) : null,
        status: String(r.status) as ConnectModelRecord['status'],
        latestPrice: snap ? this.mapPriceSnapshot(snap) : null,
      };
    });
  }

  listPriceSnapshots(modelId?: string, limit = 50): ConnectPriceSnapshot[] {
    const rows = modelId
      ? (this.db
          .prepare(
            `SELECT * FROM connect_price_snapshots WHERE model_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`,
          )
          .all(modelId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare(`SELECT * FROM connect_price_snapshots ORDER BY created_at DESC, rowid DESC LIMIT ?`)
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => this.mapPriceSnapshot(r));
  }

  getLatestFxRate(base = 'USD', quote = 'INR'): ConnectFxRate | null {
    const r = this.db
      .prepare(
        `SELECT * FROM connect_fx_rates WHERE base_currency = ? AND quote_currency = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(base, quote) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      baseCurrency: String(r.base_currency),
      quoteCurrency: String(r.quote_currency),
      rateScaled: Number(r.rate_scaled),
      scale: Number(r.scale),
      spreadBps: Number(r.spread_bps),
      source: String(r.source),
      validFrom: String(r.valid_from),
      expiresAt: String(r.expires_at),
    };
  }

  importModelPricing(params: {
    providerId: string;
    modelSlug: string;
    displayName: string;
    modality?: string;
    contextWindowTokens?: number | null;
    inputPricePer1mMicroUsd: number;
    outputPricePer1mMicroUsd: number;
    cachedInputPricePer1mMicroUsd?: number | null;
    reasoningPricePer1mMicroUsd?: number | null;
    sourceType: ConnectPriceSourceType;
    sourceUrl?: string;
    ttlSeconds?: number;
    batchDiscountBps?: number;
    providerFeeBps?: number;
  }): { modelId: string; snapshot: ConnectPriceSnapshot } {
    if (
      !Number.isInteger(params.inputPricePer1mMicroUsd) ||
      params.inputPricePer1mMicroUsd < 0 ||
      !Number.isInteger(params.outputPricePer1mMicroUsd) ||
      params.outputPricePer1mMicroUsd < 0 ||
      (params.inputPricePer1mMicroUsd === 0 && params.outputPricePer1mMicroUsd === 0)
    ) {
      throw new ConnectError('INVALID_PRICING', 'Pricing must contain valid positive integer micro-USD values', 400);
    }

    const prov = this.db
      .prepare(`SELECT id FROM connect_providers WHERE id = ?`)
      .get(params.providerId) as { id: string } | undefined;
    if (!prov) throw new ConnectError('PROVIDER_NOT_FOUND', `Provider ${params.providerId} not found`, 404);

    const ts = nowIso();
    const ttlMs = (params.ttlSeconds ?? 86400) * 1000;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();
    const modelId = `${params.providerId}:${params.modelSlug}`;

    this.db
      .prepare(
        `INSERT INTO connect_models (id, provider_id, model_slug, display_name, modality, context_window_tokens, status, metadata, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', '{}', ?, ?)
         ON CONFLICT(provider_id, model_slug) DO UPDATE SET display_name = excluded.display_name, context_window_tokens = excluded.context_window_tokens, updated_at = excluded.updated_at`,
      )
      .run(
        modelId,
        params.providerId,
        params.modelSlug,
        params.displayName,
        params.modality ?? 'TEXT',
        params.contextWindowTokens ?? null,
        ts,
        ts,
      );

    const snapId = crypto.randomUUID();
    const version = `v-${Date.now().toString(36)}`;
    this.db
      .prepare(
        `INSERT INTO connect_price_snapshots (
           id, snapshot_version, provider_id, model_id, source_type, source_url, currency,
           input_price_per_1m_micro_usd, output_price_per_1m_micro_usd,
           cached_input_price_per_1m_micro_usd, reasoning_price_per_1m_micro_usd,
           tool_call_fee_micro_usd, batch_discount_bps, provider_fee_bps,
           verified, valid_from, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, 0, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        snapId,
        version,
        params.providerId,
        modelId,
        params.sourceType,
        params.sourceUrl ?? '',
        params.inputPricePer1mMicroUsd,
        params.outputPricePer1mMicroUsd,
        params.cachedInputPricePer1mMicroUsd ?? null,
        params.reasoningPricePer1mMicroUsd ?? null,
        params.batchDiscountBps ?? 0,
        params.providerFeeBps ?? 0,
        ts,
        expiresAt,
        ts,
      );

    this.db
      .prepare(`UPDATE connect_providers SET pricing_sync_status = ?, updated_at = ? WHERE id = ?`)
      .run(params.sourceType === 'OFFICIAL_API' ? 'SYNCED' : 'MANUAL_IMPORT', ts, params.providerId);

    this.audit({
      providerId: params.providerId,
      action: 'PRICING_SNAPSHOT_IMPORTED',
      resourceType: 'PRICE_SNAPSHOT',
      resourceId: snapId,
      metadata: { modelSlug: params.modelSlug, sourceType: params.sourceType, version },
    });

    const row = this.db
      .prepare(`SELECT * FROM connect_price_snapshots WHERE id = ?`)
      .get(snapId) as Record<string, unknown>;
    return { modelId, snapshot: this.mapPriceSnapshot(row) };
  }

  async syncProviderPricing(providerId = 'openrouter'): Promise<{
    providerId: string;
    syncedCount: number;
    status: string;
    message: string;
  }> {
    const adapter = getProviderAdapter(providerId);
    if (!adapter) {
      throw new ConnectError('PROVIDER_NOT_FOUND', `Adapter not found for ${providerId}`, 404);
    }
    const caps = adapter.getCapabilities();
    if (!caps.syncPricing) {
      return {
        providerId,
        syncedCount: 0,
        status: 'UNSUPPORTED',
        message: `${adapter.displayName} does not expose automated pricing sync. Use admin import.`,
      };
    }

    const models = await adapter.getModels();
    let count = 0;
    for (const m of models) {
      this.importModelPricing({
        providerId,
        modelSlug: m.modelSlug,
        displayName: m.displayName,
        modality: m.modality,
        contextWindowTokens: m.contextWindowTokens,
        inputPricePer1mMicroUsd: m.inputPricePer1mMicroUsd,
        outputPricePer1mMicroUsd: m.outputPricePer1mMicroUsd,
        cachedInputPricePer1mMicroUsd: m.cachedInputPricePer1mMicroUsd ?? null,
        sourceType: m.sourceType,
        sourceUrl: m.sourceUrl,
      });
      count += 1;
    }

    const verification = await adapter.verifyConnection();
    const bal = await adapter.getBalance();
    const ts = nowIso();
    this.db
      .prepare(
        `UPDATE connect_connections
         SET status = ?, last_verified_at = ?, last_known_balance_micro_usd = ?, balance_source = ?, updated_at = ?
         WHERE provider_id = ?`,
      )
      .run(
        verification.status,
        ts,
        bal.available ? bal.balanceMicroUsd : null,
        bal.source,
        ts,
        providerId,
      );

    return {
      providerId,
      syncedCount: count,
      status: count > 0 ? 'SYNCED' : 'NO_REMOTE_DATA',
      message:
        count > 0
          ? `Synced ${count} model pricing snapshots from ${adapter.displayName}.`
          : `Could not fetch live pricing from ${adapter.displayName}; existing snapshots preserved.`,
    };
  }

  createQuote(params: {
    userId: string;
    providerId: string;
    modelId: string;
    creditsAmount: number;
    redemptionMethod?: string;
    usageType?: ConnectUsageType;
    overrideProviderCostMicroUsd?: number;
  }): ConnectConversionQuote {
    const wallet = this.ledger.getWalletByUserId(params.userId);
    if (!wallet) throw new ConnectError('WALLET_NOT_FOUND', 'Wallet not found', 404);

    const provider = this.getProviderById(params.providerId);
    if (!provider) throw new ConnectError('PROVIDER_NOT_FOUND', 'Provider not found', 404);
    if (provider.integrationStatus === 'UNAVAILABLE' || !provider.redemptionEnabled) {
      throw new ConnectError(
        'PROVIDER_UNSUPPORTED',
        `${provider.displayName} does not currently support redemption quotes.`,
        422,
      );
    }

    const snapRow = this.db
      .prepare(
        `SELECT * FROM connect_price_snapshots WHERE model_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .get(params.modelId) as Record<string, unknown> | undefined;
    if (!snapRow) {
      throw new ConnectError('PRICING_UNAVAILABLE', 'No verified pricing snapshot found for model', 422);
    }
    const snap = this.mapPriceSnapshot(snapRow);

    const fx = this.getLatestFxRate('USD', 'INR');
    if (!fx) {
      throw new ConnectError('FX_UNAVAILABLE', 'No active FX rate available', 422);
    }

    // Reserve check (sandbox/live strictly isolated)
    const reserve = this.db
      .prepare(
        `SELECT * FROM connect_provider_reserves WHERE environment = ? AND currency = 'USD' AND provider_id = ?`,
      )
      .get(provider.environment, provider.id) as Record<string, unknown> | undefined;
    if (!reserve || Number(reserve.redemptions_suspended)) {
      throw new ConnectError('REDEMPTIONS_SUSPENDED', 'Redemptions are currently suspended for this provider/environment', 503);
    }

    let calc;
    try {
      calc = computeSustainableConversionQuote({
        creditsAmount: params.creditsAmount,
        redemptionValueMinorInr: SANDBOX_OTT_DENOMINATION.redemptionValueMinorInr,
        fx,
        priceSnapshot: snap,
        usageType: params.usageType ?? 'STANDARD',
        overrideProviderCostMicroUsd: params.overrideProviderCostMicroUsd,
      });
    } catch (err) {
      const code = err instanceof Error ? err.message : 'QUOTE_REJECTED';
      throw new ConnectError(code, `Conversion quote rejected: ${code}`, 422);
    }

    const availableReserve =
      Number(reserve.verified_reserve_micro_usd) - Number(reserve.reserved_obligation_micro_usd);
    if (availableReserve < calc.providerBudgetMicroUsd) {
      throw new ConnectError(
        'INSUFFICIENT_RESERVES',
        'Insufficient verified reserves to back this conversion quote',
        422,
      );
    }

    const ts = nowIso();
    const expiresAt = new Date(Date.now() + CONNECT_FEE_CONFIG.quoteTtlSeconds * 1000).toISOString();
    const id = crypto.randomUUID();
    const quoteRef = genRef('QTE');

    this.db
      .prepare(
        `INSERT INTO connect_conversion_quotes (
           id, quote_reference, user_id, wallet_id, provider_id, model_id, price_snapshot_id, fx_rate_id,
           asset_id, environment, redemption_method, usage_type, credits_amount, redemption_value_minor_inr,
           provider_budget_micro_usd, estimated_provider_cost_micro_usd, processing_fee_micro_usd,
           fx_cost_micro_usd, risk_buffer_micro_usd, platform_margin_micro_usd,
           estimated_input_tokens, estimated_output_tokens, restrictions, status, expires_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OTT_SANDBOX', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`,
      )
      .run(
        id,
        quoteRef,
        params.userId,
        wallet.id,
        provider.id,
        params.modelId,
        snap.id,
        fx.id,
        provider.environment,
        params.redemptionMethod ?? 'SANDBOX_ALLOCATION',
        params.usageType ?? 'STANDARD',
        params.creditsAmount,
        calc.redemptionValueMinorInr,
        calc.providerBudgetMicroUsd,
        calc.estimatedProviderCostMicroUsd,
        calc.processingFeeMicroUsd,
        calc.fxCostMicroUsd,
        calc.riskBufferMicroUsd,
        calc.platformMarginMicroUsd,
        calc.estimatedInputTokens,
        calc.estimatedOutputTokens,
        provider.transferRestrictions,
        expiresAt,
        ts,
      );

    return this.getQuoteById(params.userId, id)!;
  }

  private mapQuote(r: Record<string, unknown>): ConnectConversionQuote {
    return {
      id: String(r.id),
      quoteReference: String(r.quote_reference),
      userId: String(r.user_id),
      walletId: String(r.wallet_id),
      providerId: String(r.provider_id),
      modelId: r.model_id ? String(r.model_id) : null,
      priceSnapshotId: String(r.price_snapshot_id),
      fxRateId: r.fx_rate_id ? String(r.fx_rate_id) : null,
      assetId: String(r.asset_id),
      environment: String(r.environment) as ConnectEnvironment,
      redemptionMethod: String(r.redemption_method),
      usageType: String(r.usage_type) as ConnectUsageType,
      creditsAmount: Number(r.credits_amount),
      redemptionValueMinorInr: Number(r.redemption_value_minor_inr),
      providerBudgetMicroUsd: Number(r.provider_budget_micro_usd),
      estimatedProviderCostMicroUsd: Number(r.estimated_provider_cost_micro_usd),
      processingFeeMicroUsd: Number(r.processing_fee_micro_usd),
      fxCostMicroUsd: Number(r.fx_cost_micro_usd),
      riskBufferMicroUsd: Number(r.risk_buffer_micro_usd),
      platformMarginMicroUsd: Number(r.platform_margin_micro_usd),
      estimatedInputTokens: Number(r.estimated_input_tokens),
      estimatedOutputTokens: Number(r.estimated_output_tokens),
      restrictions: String(r.restrictions || ''),
      status: String(r.status) as ConnectConversionQuote['status'],
      expiresAt: String(r.expires_at),
      createdAt: String(r.created_at),
    };
  }

  getQuoteById(userId: string, quoteId: string): ConnectConversionQuote | null {
    const r = this.db
      .prepare(`SELECT * FROM connect_conversion_quotes WHERE id = ?`)
      .get(quoteId) as Record<string, unknown> | undefined;
    if (!r) return null;
    if (String(r.user_id) !== userId) {
      throw new ConnectError('FORBIDDEN', 'You can only access your own quotes', 403);
    }
    return this.mapQuote(r);
  }

  async executeAllocation(params: {
    userId: string;
    quoteId: string;
    idempotencyKey: string;
    adapterOverride?: ProviderAdapter;
  }): Promise<{
    allocation: ConnectAllocation;
    settlement: ConnectSettlement | null;
    deduplicated: boolean;
  }> {
    if (!params.idempotencyKey || params.idempotencyKey.trim().length < 4) {
      throw new ConnectError('INVALID_IDEMPOTENCY_KEY', 'Valid Idempotency-Key required', 400);
    }

    const requestHash = hashRequestPayload({ quoteId: params.quoteId });

    // Phase 1: Atomic reservation inside BEGIN IMMEDIATE
    const prep = this.ledger.runInImmediateTx(() => {
      const existing = this.db
        .prepare(`SELECT * FROM connect_allocations WHERE user_id = ? AND idempotency_key = ?`)
        .get(params.userId, params.idempotencyKey.trim()) as Record<string, unknown> | undefined;

      if (existing) {
        if (String(existing.request_hash) && String(existing.request_hash) !== requestHash) {
          throw new ConnectError('IDEMPOTENCY_CONFLICT', 'Idempotency key reused with different quote', 409);
        }
        return { deduplicated: true as const, allocationId: String(existing.id) };
      }

      const quoteRow = this.db
        .prepare(`SELECT * FROM connect_conversion_quotes WHERE id = ?`)
        .get(params.quoteId) as Record<string, unknown> | undefined;
      if (!quoteRow) throw new ConnectError('QUOTE_NOT_FOUND', 'Quote not found', 404);
      if (String(quoteRow.user_id) !== params.userId) {
        throw new ConnectError('FORBIDDEN', 'Quote belongs to another user', 403);
      }
      if (String(quoteRow.status) !== 'ACTIVE') {
        throw new ConnectError('QUOTE_ALREADY_USED', `Quote status is ${String(quoteRow.status)}`, 409);
      }
      if (new Date(String(quoteRow.expires_at)).getTime() <= Date.now()) {
        this.db.prepare(`UPDATE connect_conversion_quotes SET status = 'EXPIRED' WHERE id = ?`).run(params.quoteId);
        throw new ConnectError('QUOTE_EXPIRED', 'Conversion quote has expired. Request a fresh quote.', 422);
      }

      const wallet = this.ledger.getWalletByUserId(params.userId);
      if (!wallet) throw new ConnectError('WALLET_NOT_FOUND', 'Wallet not found', 404);
      if (wallet.status !== 'ACTIVE') throw new ConnectError('WALLET_INACTIVE', 'Wallet is not active', 403);

      const creditsAmount = Number(quoteRow.credits_amount);
      const budgetMicroUsd = Number(quoteRow.provider_budget_micro_usd);
      const providerId = String(quoteRow.provider_id);
      const env = String(quoteRow.environment) as ConnectEnvironment;

      if (wallet.availableCredits < creditsAmount) {
        throw new ConnectError('INSUFFICIENT_BALANCE', 'Insufficient available OTT credits in wallet', 422);
      }

      // Sandbox/live isolation & reserve availability check
      const reserve = this.db
        .prepare(
          `SELECT * FROM connect_provider_reserves WHERE environment = ? AND currency = 'USD' AND provider_id = ?`,
        )
        .get(env, providerId) as Record<string, unknown> | undefined;
      if (!reserve || Number(reserve.redemptions_suspended)) {
        throw new ConnectError('REDEMPTIONS_SUSPENDED', 'Redemptions are suspended for this reserve', 503);
      }
      const availReserve =
        Number(reserve.verified_reserve_micro_usd) - Number(reserve.reserved_obligation_micro_usd);
      if (availReserve < budgetMicroUsd) {
        throw new ConnectError('INSUFFICIENT_RESERVES', 'Insufficient verified reserve backing', 422);
      }

      const ts = nowIso();
      const allocationId = crypto.randomUUID();
      const allocRef = genRef('ALC');

      // Reserve credits in double-entry ledger (USER_ASSET -> SYS:CONNECT_ESCROW)
      const userCreditId = this.getCreditAccountId(wallet.id);
      const escrowId = this.getSystemAccountId('SYS:CONNECT_ESCROW');
      const lockJournalId = this.createJournal({
        journalType: 'CONNECT_ESCROW_LOCK',
        description: `Ottune Connect allocation reserve (${allocRef})`,
        metadata: { allocationId, allocRef, providerId, creditsAmount },
        lines: [
          { accountId: userCreditId, direction: 'DEBIT', amount: creditsAmount },
          { accountId: escrowId, direction: 'CREDIT', amount: creditsAmount },
        ],
      });

      this.db
        .prepare(
          `UPDATE wallets
           SET available_credits = available_credits - ?,
               pending_credits = pending_credits + ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(creditsAmount, creditsAmount, ts, wallet.id);

      this.db
        .prepare(
          `UPDATE connect_provider_reserves
           SET reserved_obligation_micro_usd = reserved_obligation_micro_usd + ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(budgetMicroUsd, ts, String(reserve.id));

      this.db
        .prepare(`UPDATE connect_conversion_quotes SET status = 'USED' WHERE id = ?`)
        .run(params.quoteId);

      this.db
        .prepare(
          `INSERT INTO connect_allocations (
             id, allocation_reference, quote_id, user_id, wallet_id, provider_id, model_id,
             environment, redemption_method, credits_amount, provider_budget_micro_usd,
             state, idempotency_key, request_hash, lock_journal_id, failure_reason, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?, ?, ?, '', ?, ?)`,
        )
        .run(
          allocationId,
          allocRef,
          params.quoteId,
          params.userId,
          wallet.id,
          providerId,
          quoteRow.model_id ? String(quoteRow.model_id) : null,
          env,
          String(quoteRow.redemption_method),
          creditsAmount,
          budgetMicroUsd,
          params.idempotencyKey.trim(),
          requestHash,
          lockJournalId,
          ts,
          ts,
        );

      this.recordEvent({
        allocationId,
        eventType: 'CREDITS_RESERVED',
        fromState: 'QUOTED',
        toState: 'RESERVED',
        payload: { creditsAmount, budgetMicroUsd, lockJournalId },
      });

      return {
        deduplicated: false as const,
        allocationId,
        allocRef,
        providerId,
        modelId: quoteRow.model_id ? String(quoteRow.model_id) : null,
        env,
        creditsAmount,
        budgetMicroUsd,
        walletDbId: wallet.id,
        reserveId: String(reserve.id),
        platformMarginMicroUsd: Number(quoteRow.platform_margin_micro_usd),
      };
    });

    if (prep.deduplicated) {
      return {
        allocation: this.getAllocationById(params.userId, prep.allocationId)!,
        settlement: this.getSettlementByAllocationId(prep.allocationId),
        deduplicated: true,
      };
    }

    // Mark SUBMITTED before calling adapter
    this.db
      .prepare(`UPDATE connect_allocations SET state = 'SUBMITTED', updated_at = ? WHERE id = ?`)
      .run(nowIso(), prep.allocationId);
    this.recordEvent({
      allocationId: prep.allocationId,
      eventType: 'SUBMITTED_TO_PROVIDER',
      fromState: 'RESERVED',
      toState: 'SUBMITTED',
    });

    const adapter = params.adapterOverride ?? getProviderAdapter(prep.providerId);
    if (!adapter) {
      this.reverseAllocationInternal(prep.allocationId, prep.walletDbId, prep.reserveId, prep.creditsAmount, prep.budgetMicroUsd, 'Adapter unavailable');
      return {
        allocation: this.getAllocationById(params.userId, prep.allocationId)!,
        settlement: this.getSettlementByAllocationId(prep.allocationId),
        deduplicated: false,
      };
    }

    let execResult: { outcome: 'SETTLED' | 'FAILED' | 'UNKNOWN'; externalReference: string | null; message: string };
    try {
      execResult = await adapter.executeAuthorizedRedemption({
        allocationRef: prep.allocRef,
        providerBudgetMicroUsd: prep.budgetMicroUsd,
        modelSlug: prep.modelId,
        sandboxMode: prep.env === 'SANDBOX',
      });
    } catch (err) {
      execResult = {
        outcome: 'UNKNOWN',
        externalReference: null,
        message: err instanceof Error ? err.message : 'Unknown provider error',
      };
    }

    // Phase 2: Finalize state atomically based on provider outcome
    if (execResult.outcome === 'SETTLED') {
      this.ledger.runInImmediateTx(() => {
        const ts = nowIso();
        const escrowId = this.getSystemAccountId('SYS:CONNECT_ESCROW');
        const settledId = this.getSystemAccountId('SYS:CONNECT_SETTLED');
        const settlementJournalId = this.createJournal({
          journalType: 'CONNECT_SETTLEMENT',
          description: `Ottune Connect settlement (${prep.allocRef})`,
          metadata: { allocationId: prep.allocationId, externalRef: execResult.externalReference },
          lines: [
            { accountId: escrowId, direction: 'DEBIT', amount: prep.creditsAmount },
            { accountId: settledId, direction: 'CREDIT', amount: prep.creditsAmount },
          ],
        });

        this.db
          .prepare(`UPDATE wallets SET pending_credits = pending_credits - ?, updated_at = ? WHERE id = ?`)
          .run(prep.creditsAmount, ts, prep.walletDbId);

        this.db
          .prepare(
            `UPDATE connect_provider_reserves
             SET reserved_obligation_micro_usd = reserved_obligation_micro_usd - ?,
                 settled_obligation_micro_usd = settled_obligation_micro_usd + ?,
                 platform_fee_revenue_micro_usd = platform_fee_revenue_micro_usd + ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(prep.budgetMicroUsd, prep.budgetMicroUsd, prep.platformMarginMicroUsd, ts, prep.reserveId);

        const txId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO transactions (
               id, reference, type, status, sender_wallet_id, recipient_wallet_id,
               amount, fee_amount, note, journal_id, metadata, created_at, updated_at
             ) VALUES (?, ?, 'CONNECT_ALLOCATION', 'COMPLETED', ?, NULL, ?, 0, ?, ?, ?, ?, ?)`,
          )
          .run(
            txId,
            genRef('CTX'),
            prep.walletDbId,
            prep.creditsAmount,
            `Connect ${prep.env} allocation to ${prep.providerId} (${execResult.externalReference || prep.allocRef})`,
            settlementJournalId,
            JSON.stringify({ allocRef: prep.allocRef, providerId: prep.providerId, mode: 'SANDBOX_SIM' }),
            ts,
            ts,
          );

        const settlementId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO connect_settlements (
               id, settlement_reference, allocation_id, provider_id, environment,
               settlement_mode, settlement_journal_id, wallet_transaction_id,
               external_reference, status, details, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'SETTLED', ?, ?, ?)`,
          )
          .run(
            settlementId,
            genRef('CST'),
            prep.allocationId,
            prep.providerId,
            prep.env,
            prep.env === 'SANDBOX' ? 'SANDBOX_SIM' : 'AUTHORIZED_LIVE',
            settlementJournalId,
            txId,
            execResult.externalReference,
            JSON.stringify({ message: execResult.message }),
            ts,
            ts,
          );

        this.db
          .prepare(
            `UPDATE connect_allocations SET state = 'SETTLED', external_settlement_ref = ?, updated_at = ? WHERE id = ?`,
          )
          .run(execResult.externalReference, ts, prep.allocationId);

        this.recordEvent({
          allocationId: prep.allocationId,
          settlementId,
          eventType: 'SETTLEMENT_CONFIRMED',
          fromState: 'SUBMITTED',
          toState: 'SETTLED',
          payload: { externalReference: execResult.externalReference, settlementJournalId },
        });
      });
    } else if (execResult.outcome === 'FAILED') {
      this.reverseAllocationInternal(
        prep.allocationId,
        prep.walletDbId,
        prep.reserveId,
        prep.creditsAmount,
        prep.budgetMicroUsd,
        execResult.message,
      );
    } else {
      // UNKNOWN outcome: DO NOT retry external transfer and DO NOT permanently debit.
      this.ledger.runInImmediateTx(() => {
        const ts = nowIso();
        this.db
          .prepare(
            `UPDATE connect_provider_reserves
             SET unreconciled_obligation_micro_usd = unreconciled_obligation_micro_usd + ?,
                 updated_at = ?
             WHERE id = ?`,
          )
          .run(prep.budgetMicroUsd, ts, prep.reserveId);

        const settlementId = crypto.randomUUID();
        this.db
          .prepare(
            `INSERT INTO connect_settlements (
               id, settlement_reference, allocation_id, provider_id, environment,
               settlement_mode, status, details, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, 'RECONCILIATION_REQUIRED', ?, ?, ?)`,
          )
          .run(
            settlementId,
            genRef('CST'),
            prep.allocationId,
            prep.providerId,
            prep.env,
            prep.env === 'SANDBOX' ? 'SANDBOX_SIM' : 'AUTHORIZED_LIVE',
            JSON.stringify({ message: execResult.message }),
            ts,
            ts,
          );

        this.db
          .prepare(
            `UPDATE connect_allocations SET state = 'RECONCILIATION_REQUIRED', failure_reason = ?, updated_at = ? WHERE id = ?`,
          )
          .run(execResult.message, ts, prep.allocationId);

        this.recordEvent({
          allocationId: prep.allocationId,
          settlementId,
          eventType: 'UNKNOWN_PROVIDER_RESPONSE',
          fromState: 'SUBMITTED',
          toState: 'RECONCILIATION_REQUIRED',
          payload: { message: execResult.message },
        });

        this.audit({
          userId: params.userId,
          providerId: prep.providerId,
          action: 'RECONCILIATION_REQUIRED',
          resourceType: 'ALLOCATION',
          resourceId: prep.allocationId,
          severity: 'CRITICAL',
          metadata: { message: execResult.message },
        });
      });
    }

    return {
      allocation: this.getAllocationById(params.userId, prep.allocationId)!,
      settlement: this.getSettlementByAllocationId(prep.allocationId),
      deduplicated: false,
    };
  }

  private reverseAllocationInternal(
    allocationId: string,
    walletDbId: string,
    reserveId: string,
    creditsAmount: number,
    budgetMicroUsd: number,
    reason: string,
  ): void {
    this.ledger.runInImmediateTx(() => {
      const ts = nowIso();
      const escrowId = this.getSystemAccountId('SYS:CONNECT_ESCROW');
      const userCreditId = this.getCreditAccountId(walletDbId);
      const reversalJournalId = this.createJournal({
        journalType: 'CONNECT_REVERSAL',
        description: `Safe credit reversal for failed Connect allocation`,
        metadata: { allocationId, reason },
        lines: [
          { accountId: escrowId, direction: 'DEBIT', amount: creditsAmount },
          { accountId: userCreditId, direction: 'CREDIT', amount: creditsAmount },
        ],
      });

      this.db
        .prepare(
          `UPDATE wallets
           SET available_credits = available_credits + ?,
               pending_credits = pending_credits - ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(creditsAmount, creditsAmount, ts, walletDbId);

      this.db
        .prepare(
          `UPDATE connect_provider_reserves
           SET reserved_obligation_micro_usd = MAX(0, reserved_obligation_micro_usd - ?),
               updated_at = ?
           WHERE id = ?`,
        )
        .run(budgetMicroUsd, ts, reserveId);

      const txId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO transactions (
             id, reference, type, status, sender_wallet_id, recipient_wallet_id,
             amount, fee_amount, note, journal_id, metadata, created_at, updated_at
           ) VALUES (?, ?, 'CONNECT_REVERSAL', 'REFUNDED', NULL, ?, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .run(txId, genRef('CTX'), walletDbId, creditsAmount, `Connect reversal: ${reason}`, reversalJournalId, JSON.stringify({ allocationId }), ts, ts);

      const settlementId = crypto.randomUUID();
      this.db
        .prepare(
          `INSERT INTO connect_settlements (
             id, settlement_reference, allocation_id, provider_id, environment,
             settlement_mode, reversal_journal_id, wallet_transaction_id,
             status, details, created_at, updated_at
           ) SELECT ?, ?, id, provider_id, environment, 'SANDBOX_SIM', ?, ?, 'REVERSED', ?, ?, ?
             FROM connect_allocations WHERE id = ?`,
        )
        .run(settlementId, genRef('CST'), reversalJournalId, txId, JSON.stringify({ reason }), ts, ts, allocationId);

      this.db
        .prepare(`UPDATE connect_allocations SET state = 'REVERSED', failure_reason = ?, updated_at = ? WHERE id = ?`)
        .run(reason, ts, allocationId);

      this.recordEvent({
        allocationId,
        settlementId,
        eventType: 'CREDITS_REVERSED',
        fromState: 'SUBMITTED',
        toState: 'REVERSED',
        payload: { reason, reversalJournalId },
      });
    });
  }

  private mapAllocation(r: Record<string, unknown>): ConnectAllocation {
    return {
      id: String(r.id),
      allocationReference: String(r.allocation_reference),
      quoteId: String(r.quote_id),
      userId: String(r.user_id),
      walletId: String(r.wallet_id),
      providerId: String(r.provider_id),
      modelId: r.model_id ? String(r.model_id) : null,
      environment: String(r.environment) as ConnectEnvironment,
      redemptionMethod: String(r.redemption_method),
      creditsAmount: Number(r.credits_amount),
      providerBudgetMicroUsd: Number(r.provider_budget_micro_usd),
      state: String(r.state) as ConnectAllocationState,
      externalSettlementRef: r.external_settlement_ref ? String(r.external_settlement_ref) : null,
      failureReason: String(r.failure_reason || ''),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  getAllocationById(userId: string, allocationId: string): ConnectAllocation | null {
    const r = this.db
      .prepare(`SELECT * FROM connect_allocations WHERE id = ?`)
      .get(allocationId) as Record<string, unknown> | undefined;
    if (!r) return null;
    if (String(r.user_id) !== userId) throw new ConnectError('FORBIDDEN', 'Forbidden', 403);
    return this.mapAllocation(r);
  }

  listUserAllocations(userId: string, limit = 50): ConnectAllocation[] {
    const rows = this.db
      .prepare(`SELECT * FROM connect_allocations WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`)
      .all(userId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapAllocation(r));
  }

  getSettlementByAllocationId(allocationId: string): ConnectSettlement | null {
    const r = this.db
      .prepare(
        `SELECT s.*, a.allocation_reference, a.credits_amount, a.provider_budget_micro_usd
         FROM connect_settlements s
         JOIN connect_allocations a ON a.id = s.allocation_id
         WHERE s.allocation_id = ?`,
      )
      .get(allocationId) as Record<string, unknown> | undefined;
    return r ? this.mapSettlement(r) : null;
  }

  getSettlementById(userId: string, settlementId: string): ConnectSettlement | null {
    const r = this.db
      .prepare(
        `SELECT s.*, a.allocation_reference, a.credits_amount, a.provider_budget_micro_usd, a.user_id
         FROM connect_settlements s
         JOIN connect_allocations a ON a.id = s.allocation_id
         WHERE s.id = ?`,
      )
      .get(settlementId) as Record<string, unknown> | undefined;
    if (!r) return null;
    if (String(r.user_id) !== userId) throw new ConnectError('FORBIDDEN', 'Forbidden', 403);
    return this.mapSettlement(r);
  }

  listUserSettlements(userId: string, limit = 50): ConnectSettlement[] {
    const rows = this.db
      .prepare(
        `SELECT s.*, a.allocation_reference, a.credits_amount, a.provider_budget_micro_usd
         FROM connect_settlements s
         JOIN connect_allocations a ON a.id = s.allocation_id
         WHERE a.user_id = ?
         ORDER BY s.created_at DESC
         LIMIT ?`,
      )
      .all(userId, limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapSettlement(r));
  }

  private mapSettlement(r: Record<string, unknown>): ConnectSettlement {
    return {
      id: String(r.id),
      settlementReference: String(r.settlement_reference),
      allocationId: String(r.allocation_id),
      allocationReference: String(r.allocation_reference),
      providerId: String(r.provider_id),
      environment: String(r.environment) as ConnectEnvironment,
      settlementMode: String(r.settlement_mode) as ConnectSettlement['settlementMode'],
      settlementJournalId: r.settlement_journal_id ? String(r.settlement_journal_id) : null,
      reversalJournalId: r.reversal_journal_id ? String(r.reversal_journal_id) : null,
      walletTransactionId: r.wallet_transaction_id ? String(r.wallet_transaction_id) : null,
      externalReference: r.external_reference ? String(r.external_reference) : null,
      creditsAmount: Number(r.credits_amount),
      providerBudgetMicroUsd: Number(r.provider_budget_micro_usd),
      status: String(r.status) as ConnectSettlement['status'],
      details: JSON.parse(String(r.details || '{}')),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  listReserves(): ConnectReserveRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM connect_provider_reserves ORDER BY environment DESC, provider_id ASC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      environment: String(r.environment) as ConnectEnvironment,
      currency: String(r.currency),
      providerId: r.provider_id ? String(r.provider_id) : null,
      verifiedReserveMicroUsd: Number(r.verified_reserve_micro_usd),
      reservedObligationMicroUsd: Number(r.reserved_obligation_micro_usd),
      settledObligationMicroUsd: Number(r.settled_obligation_micro_usd),
      platformFeeRevenueMicroUsd: Number(r.platform_fee_revenue_micro_usd),
      unreconciledObligationMicroUsd: Number(r.unreconciled_obligation_micro_usd),
      maxExposureMicroUsd: Number(r.max_exposure_micro_usd),
      redemptionsSuspended: Boolean(r.redemptions_suspended),
      updatedAt: String(r.updated_at),
    }));
  }

  runReconciliation(environment: ConnectEnvironment = 'SANDBOX'): ConnectReconciliationReport {
    const escrowBalance = this.getAccountBalance(this.getSystemAccountId('SYS:CONNECT_ESCROW'));
    const walletsRow = this.db
      .prepare(`SELECT COALESCE(SUM(available_credits + pending_credits), 0) AS total FROM wallets`)
      .get() as { total: number };
    const unrecRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM connect_allocations WHERE environment = ? AND state = 'RECONCILIATION_REQUIRED'`,
      )
      .get(environment) as { cnt: number };
    const resRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(verified_reserve_micro_usd), 0) AS verified,
                COALESCE(SUM(reserved_obligation_micro_usd), 0) AS reserved
         FROM connect_provider_reserves WHERE environment = ?`,
      )
      .get(environment) as { verified: number; reserved: number };

    const unreconciledCount = Number(unrecRow.cnt);
    const verified = Number(resRow.verified);
    const reserved = Number(resRow.reserved);
    const hasDiscrepancy = unreconciledCount > 0 || reserved > verified || escrowBalance < 0;

    const id = crypto.randomUUID();
    const ts = nowIso();
    const status: 'BALANCED' | 'DISCREPANCY' = hasDiscrepancy ? 'DISCREPANCY' : 'BALANCED';
    const details = { escrowBalance, unreconciledCount, reserveDeficit: Math.max(0, reserved - verified) };

    this.db
      .prepare(
        `INSERT INTO connect_reconciliation_runs (
           id, environment, status, outstanding_credits, escrow_credits_ledger,
           verified_reserve_micro_usd, reserved_obligation_micro_usd, unreconciled_count,
           discrepancy_details, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        environment,
        status,
        Number(walletsRow.total),
        escrowBalance,
        verified,
        reserved,
        unreconciledCount,
        JSON.stringify(details),
        ts,
      );

    return {
      id,
      environment,
      status,
      outstandingCredits: Number(walletsRow.total),
      escrowCreditsLedger: escrowBalance,
      verifiedReserveMicroUsd: verified,
      reservedObligationMicroUsd: reserved,
      unreconciledCount,
      discrepancyDetails: details,
      createdAt: ts,
    };
  }
}

const globalForConnect = globalThis as unknown as {
  __ottuneConnect?: OttuneConnectStore;
  __ottuneConnectDbPath?: string;
};

export function getConnectStore(): OttuneConnectStore {
  const currentPath = process.env.OTTUNE_DB_PATH ?? '';
  if (!globalForConnect.__ottuneConnect || globalForConnect.__ottuneConnectDbPath !== currentPath) {
    globalForConnect.__ottuneConnect = new OttuneConnectStore(getLedgerStore());
    globalForConnect.__ottuneConnectDbPath = currentPath;
  }
  return globalForConnect.__ottuneConnect;
}
