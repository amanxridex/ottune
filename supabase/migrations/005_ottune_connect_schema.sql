-- Ottune Connect V1 — PostgreSQL Schema Migration
-- Universal compute pricing, conversion, allocation, reserve, and settlement layer.
-- Strictly uses BIGINT integer fixed-point arithmetic (zero floating-point columns).

-- Extend ledger_journals and transactions constraints for Connect operations
ALTER TABLE public.ledger_journals
  DROP CONSTRAINT IF EXISTS ledger_journals_type_valid;
ALTER TABLE public.ledger_journals
  ADD CONSTRAINT ledger_journals_type_valid CHECK (
    journal_type IN (
      'PURCHASE',
      'TRANSFER',
      'REFUND',
      'REVERSAL',
      'EXCHANGE_FUNDS_DEPOSIT',
      'EXCHANGE_ESCROW_LOCK',
      'EXCHANGE_ESCROW_RELEASE',
      'EXCHANGE_SETTLEMENT',
      'EXCHANGE_FEE',
      'CONNECT_ESCROW_LOCK',
      'CONNECT_ESCROW_RELEASE',
      'CONNECT_SETTLEMENT',
      'CONNECT_REVERSAL'
    )
  );

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_type_valid;
ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_type_valid CHECK (
    type IN (
      'PURCHASE',
      'TRANSFER',
      'REFUND',
      'REVERSAL',
      'EXCHANGE_BUY',
      'EXCHANGE_SELL',
      'CONNECT_ALLOCATION',
      'CONNECT_REVERSAL'
    )
  );

-- Seed Connect system ledger accounts
INSERT INTO public.ledger_accounts (account_code, account_type, currency)
VALUES
  ('SYS:CONNECT_ESCROW', 'SYSTEM_ESCROW', 'OTT_CREDIT'),
  ('SYS:CONNECT_SETTLED', 'SYSTEM_REFUND', 'OTT_CREDIT')
ON CONFLICT (account_code) DO NOTHING;

-- 1. Provider Registry
CREATE TABLE IF NOT EXISTS public.connect_providers (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  website_url TEXT NOT NULL,
  docs_url TEXT NOT NULL,
  pricing_docs_url TEXT NOT NULL DEFAULT '',
  integration_methods JSONB NOT NULL DEFAULT '[]'::jsonb,
  integration_status TEXT NOT NULL DEFAULT 'UNAVAILABLE',
  pricing_sync_status TEXT NOT NULL DEFAULT 'PENDING',
  supported_currencies JSONB NOT NULL DEFAULT '["USD"]'::jsonb,
  settlement_capabilities JSONB NOT NULL DEFAULT '{}'::jsonb,
  credit_deposit_supported BOOLEAN NOT NULL DEFAULT FALSE,
  transfer_restrictions TEXT NOT NULL DEFAULT '',
  verification_status TEXT NOT NULL DEFAULT 'UNVERIFIED',
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  redemption_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_providers_status_valid CHECK (
    integration_status IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')
  ),
  CONSTRAINT connect_providers_sync_status_valid CHECK (
    pricing_sync_status IN ('PENDING', 'SYNCED', 'STALE', 'ERROR', 'MANUAL_IMPORT')
  ),
  CONSTRAINT connect_providers_verification_valid CHECK (
    verification_status IN ('UNVERIFIED', 'DOCUMENTED_ONLY', 'VERIFIED_READ_ONLY', 'VERIFIED_AUTHORIZED')
  ),
  CONSTRAINT connect_providers_env_valid CHECK (environment IN ('SANDBOX', 'LIVE'))
);

-- 2. Provider Capabilities
CREATE TABLE IF NOT EXISTS public.connect_provider_capabilities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE CASCADE,
  capability_key TEXT NOT NULL,
  supported BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL DEFAULT 'UNAVAILABLE',
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_provider_capabilities_unique UNIQUE (provider_id, capability_key),
  CONSTRAINT connect_provider_capabilities_mode_valid CHECK (
    mode IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')
  )
);

-- 3. Model Registry
CREATE TABLE IF NOT EXISTS public.connect_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  model_slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  modality TEXT NOT NULL DEFAULT 'TEXT',
  context_window_tokens BIGINT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_models_provider_slug_unique UNIQUE (provider_id, model_slug),
  CONSTRAINT connect_models_status_valid CHECK (status IN ('ACTIVE', 'DEPRECATED', 'UNAVAILABLE'))
);

CREATE INDEX IF NOT EXISTS idx_connect_models_provider ON public.connect_models (provider_id, status);

-- 4. Immutable Pricing Snapshots
-- Prices stored as USD micro-units (1 USD = 1,000,000 micro-USD) per 1,000,000 tokens
-- (i.e. price_per_1m_tokens_micro_usd = 1,000,000 means $1.00 / 1M tokens)
CREATE TABLE IF NOT EXISTS public.connect_price_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_version TEXT NOT NULL,
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  model_id TEXT NOT NULL REFERENCES public.connect_models(id) ON DELETE RESTRICT,
  source_type TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'USD',
  input_price_per_1m_micro_usd BIGINT NOT NULL,
  output_price_per_1m_micro_usd BIGINT NOT NULL,
  cached_input_price_per_1m_micro_usd BIGINT,
  reasoning_price_per_1m_micro_usd BIGINT,
  context_tier_threshold_tokens BIGINT,
  context_tier_input_micro_usd BIGINT,
  context_tier_output_micro_usd BIGINT,
  tool_call_fee_micro_usd BIGINT NOT NULL DEFAULT 0,
  image_unit_price_micro_usd BIGINT,
  audio_minute_price_micro_usd BIGINT,
  batch_discount_bps INTEGER NOT NULL DEFAULT 0,
  provider_fee_bps INTEGER NOT NULL DEFAULT 0,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_price_source_valid CHECK (
    source_type IN ('OFFICIAL_API', 'ADMIN_IMPORT', 'SANDBOX_REFERENCE')
  ),
  CONSTRAINT connect_price_non_negative CHECK (
    input_price_per_1m_micro_usd >= 0 AND
    output_price_per_1m_micro_usd >= 0 AND
    tool_call_fee_micro_usd >= 0 AND
    batch_discount_bps >= 0 AND batch_discount_bps <= 10000 AND
    provider_fee_bps >= 0 AND provider_fee_bps <= 5000
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_price_snapshots_model_time
  ON public.connect_price_snapshots (model_id, created_at DESC);

-- 5. FX Rates (integer micro-units: quote_minor_per_usd_micro = INR paise per 1 USD * 10000)
-- e.g. 1 USD = 85.00 INR = 8500 paise -> rate_scaled = 85000000 (scale = 10000)
CREATE TABLE IF NOT EXISTS public.connect_fx_rates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  base_currency TEXT NOT NULL,
  quote_currency TEXT NOT NULL,
  rate_scaled BIGINT NOT NULL,
  scale BIGINT NOT NULL DEFAULT 10000,
  spread_bps INTEGER NOT NULL DEFAULT 150,
  source TEXT NOT NULL,
  valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_fx_rate_positive CHECK (rate_scaled > 0 AND scale > 0 AND spread_bps >= 0 AND spread_bps <= 2000)
);

-- 6. Conversion Quotes
CREATE TABLE IF NOT EXISTS public.connect_conversion_quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  quote_reference TEXT NOT NULL UNIQUE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  model_id TEXT REFERENCES public.connect_models(id) ON DELETE RESTRICT,
  price_snapshot_id UUID NOT NULL REFERENCES public.connect_price_snapshots(id) ON DELETE RESTRICT,
  fx_rate_id UUID REFERENCES public.connect_fx_rates(id) ON DELETE RESTRICT,
  asset_id TEXT NOT NULL DEFAULT 'OTT_SANDBOX',
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  redemption_method TEXT NOT NULL,
  usage_type TEXT NOT NULL DEFAULT 'STANDARD',
  credits_amount BIGINT NOT NULL,
  redemption_value_minor_inr BIGINT NOT NULL,
  provider_budget_micro_usd BIGINT NOT NULL,
  estimated_provider_cost_micro_usd BIGINT NOT NULL,
  processing_fee_micro_usd BIGINT NOT NULL,
  fx_cost_micro_usd BIGINT NOT NULL,
  risk_buffer_micro_usd BIGINT NOT NULL,
  platform_margin_micro_usd BIGINT NOT NULL,
  estimated_input_tokens BIGINT NOT NULL,
  estimated_output_tokens BIGINT NOT NULL,
  restrictions TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_quotes_positive CHECK (
    credits_amount > 0 AND
    redemption_value_minor_inr > 0 AND
    provider_budget_micro_usd > 0 AND
    estimated_input_tokens >= 0 AND
    estimated_output_tokens >= 0
  ),
  CONSTRAINT connect_quotes_sustainability CHECK (
    provider_budget_micro_usd >=
      estimated_provider_cost_micro_usd +
      processing_fee_micro_usd +
      fx_cost_micro_usd +
      risk_buffer_micro_usd +
      platform_margin_micro_usd
  ),
  CONSTRAINT connect_quotes_status_valid CHECK (status IN ('ACTIVE', 'USED', 'EXPIRED', 'REJECTED')),
  CONSTRAINT connect_quotes_env_valid CHECK (environment IN ('SANDBOX', 'LIVE'))
);

CREATE INDEX IF NOT EXISTS idx_connect_quotes_user ON public.connect_conversion_quotes (user_id, created_at DESC);

-- 7. Provider Connections (no plaintext credentials)
CREATE TABLE IF NOT EXISTS public.connect_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  status TEXT NOT NULL DEFAULT 'UNAVAILABLE',
  external_account_ref TEXT NOT NULL DEFAULT '',
  last_verified_at TIMESTAMPTZ,
  last_known_balance_micro_usd BIGINT,
  balance_source TEXT NOT NULL DEFAULT 'NONE',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_connections_unique UNIQUE (provider_id, environment),
  CONSTRAINT connect_connections_status_valid CHECK (
    status IN ('SANDBOX', 'READ_ONLY', 'AUTHORIZED', 'UNAVAILABLE')
  )
);

-- 8. Compute Allocations (durable state machine)
CREATE TABLE IF NOT EXISTS public.connect_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_reference TEXT NOT NULL UNIQUE,
  quote_id UUID NOT NULL REFERENCES public.connect_conversion_quotes(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  model_id TEXT REFERENCES public.connect_models(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  redemption_method TEXT NOT NULL,
  credits_amount BIGINT NOT NULL,
  provider_budget_micro_usd BIGINT NOT NULL,
  state TEXT NOT NULL DEFAULT 'RESERVED',
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL DEFAULT '',
  lock_journal_id UUID REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  external_settlement_ref TEXT,
  failure_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_allocations_unique_idem UNIQUE (user_id, idempotency_key),
  CONSTRAINT connect_allocations_credits_positive CHECK (credits_amount > 0),
  CONSTRAINT connect_allocations_state_valid CHECK (
    state IN (
      'QUOTED',
      'RESERVED',
      'SUBMITTED',
      'PROCESSING',
      'SETTLED',
      'FAILED',
      'REVERSAL_PENDING',
      'REVERSED',
      'RECONCILIATION_REQUIRED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_connect_allocations_user ON public.connect_allocations (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_connect_allocations_state ON public.connect_allocations (state, updated_at ASC);

-- 9. Connect Settlements
CREATE TABLE IF NOT EXISTS public.connect_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_reference TEXT NOT NULL UNIQUE,
  allocation_id UUID NOT NULL UNIQUE REFERENCES public.connect_allocations(id) ON DELETE RESTRICT,
  provider_id TEXT NOT NULL REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  settlement_mode TEXT NOT NULL,
  settlement_journal_id UUID REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  reversal_journal_id UUID REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  wallet_transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  external_reference TEXT,
  status TEXT NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_settlements_mode_valid CHECK (settlement_mode IN ('SANDBOX_SIM', 'AUTHORIZED_LIVE')),
  CONSTRAINT connect_settlements_status_valid CHECK (
    status IN ('SETTLED', 'FAILED', 'REVERSED', 'RECONCILIATION_REQUIRED', 'PROCESSING')
  )
);

-- 10. Immutable Settlement Events
CREATE TABLE IF NOT EXISTS public.connect_settlement_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  allocation_id UUID NOT NULL REFERENCES public.connect_allocations(id) ON DELETE RESTRICT,
  settlement_id UUID REFERENCES public.connect_settlements(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT NOT NULL,
  provider_event_id TEXT UNIQUE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 11. Treasury & Provider Reserves (isolated SANDBOX vs LIVE)
CREATE TABLE IF NOT EXISTS public.connect_provider_reserves (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  environment TEXT NOT NULL,
  currency TEXT NOT NULL,
  provider_id TEXT REFERENCES public.connect_providers(id) ON DELETE RESTRICT,
  verified_reserve_micro_usd BIGINT NOT NULL DEFAULT 0,
  reserved_obligation_micro_usd BIGINT NOT NULL DEFAULT 0,
  settled_obligation_micro_usd BIGINT NOT NULL DEFAULT 0,
  platform_fee_revenue_micro_usd BIGINT NOT NULL DEFAULT 0,
  unreconciled_obligation_micro_usd BIGINT NOT NULL DEFAULT 0,
  max_exposure_micro_usd BIGINT NOT NULL DEFAULT 1000000000,
  redemptions_suspended BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_reserves_non_negative CHECK (
    verified_reserve_micro_usd >= 0 AND
    reserved_obligation_micro_usd >= 0 AND
    settled_obligation_micro_usd >= 0 AND
    platform_fee_revenue_micro_usd >= 0 AND
    unreconciled_obligation_micro_usd >= 0
  ),
  CONSTRAINT connect_reserves_env_valid CHECK (environment IN ('SANDBOX', 'LIVE'))
);

-- 12. Reconciliation Runs
CREATE TABLE IF NOT EXISTS public.connect_reconciliation_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  status TEXT NOT NULL,
  outstanding_credits BIGINT NOT NULL DEFAULT 0,
  escrow_credits_ledger BIGINT NOT NULL DEFAULT 0,
  verified_reserve_micro_usd BIGINT NOT NULL DEFAULT 0,
  reserved_obligation_micro_usd BIGINT NOT NULL DEFAULT 0,
  unreconciled_count INTEGER NOT NULL DEFAULT 0,
  discrepancy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_recon_status_valid CHECK (status IN ('BALANCED', 'DISCREPANCY'))
);

-- 13. Connect Audit Logs
CREATE TABLE IF NOT EXISTS public.connect_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  provider_id TEXT REFERENCES public.connect_providers(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'INFO',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT connect_audit_severity_valid CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL'))
);

-- Row Level Security (RLS)
ALTER TABLE public.connect_providers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_provider_capabilities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_price_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_fx_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_conversion_quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_settlement_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_provider_reserves ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_reconciliation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.connect_audit_logs ENABLE ROW LEVEL SECURITY;

-- Public read-only catalog & pricing metadata
CREATE POLICY connect_providers_read ON public.connect_providers FOR SELECT USING (TRUE);
CREATE POLICY connect_capabilities_read ON public.connect_provider_capabilities FOR SELECT USING (TRUE);
CREATE POLICY connect_models_read ON public.connect_models FOR SELECT USING (TRUE);
CREATE POLICY connect_price_snapshots_read ON public.connect_price_snapshots FOR SELECT USING (TRUE);
CREATE POLICY connect_fx_rates_read ON public.connect_fx_rates FOR SELECT USING (TRUE);

-- User-scoped records
CREATE POLICY connect_quotes_own ON public.connect_conversion_quotes
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY connect_allocations_own ON public.connect_allocations
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
CREATE POLICY connect_settlements_own ON public.connect_settlements
  FOR SELECT USING (
    allocation_id IN (SELECT id FROM public.connect_allocations WHERE user_id = (SELECT auth.uid()))
  );
CREATE POLICY connect_audit_own ON public.connect_audit_logs
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
