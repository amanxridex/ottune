-- Ottune Pay V1 — PostgreSQL Schema Migration
-- Centralized merchant payment infrastructure sharing Ottune's double-entry ledger.
-- All credit amounts and fee values use BIGINT integer base units.

ALTER TABLE public.ledger_journals
  DROP CONSTRAINT IF EXISTS ledger_journals_type_valid;
ALTER TABLE public.ledger_journals
  ADD CONSTRAINT ledger_journals_type_valid CHECK (
    journal_type IN (
      'PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL',
      'EXCHANGE_FUNDS_DEPOSIT', 'EXCHANGE_ESCROW_LOCK', 'EXCHANGE_ESCROW_RELEASE',
      'EXCHANGE_SETTLEMENT', 'EXCHANGE_FEE',
      'CONNECT_ESCROW_LOCK', 'CONNECT_ESCROW_RELEASE', 'CONNECT_SETTLEMENT', 'CONNECT_REVERSAL',
      'PAY_AUTH_LOCK', 'PAY_AUTH_RELEASE', 'PAY_CAPTURE', 'PAY_REFUND'
    )
  );

ALTER TABLE public.transactions
  DROP CONSTRAINT IF EXISTS transactions_type_valid;
ALTER TABLE public.transactions
  ADD CONSTRAINT transactions_type_valid CHECK (
    type IN (
      'PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL',
      'EXCHANGE_BUY', 'EXCHANGE_SELL',
      'CONNECT_ALLOCATION', 'CONNECT_REVERSAL',
      'PAY_PAYMENT', 'PAY_REFUND'
    )
  );

-- Seed Ottune Pay system ledger accounts
INSERT INTO public.ledger_accounts (account_code, account_type, currency)
VALUES
  ('SYS:PAY_ESCROW', 'SYSTEM_ESCROW', 'OTT_CREDIT'),
  ('SYS:PAY_FEE', 'SYSTEM_FEE', 'OTT_CREDIT')
ON CONFLICT (account_code) DO NOTHING;

-- 1. Fee Schedules (versioned, frozen at authorization time)
CREATE TABLE IF NOT EXISTS public.pay_fee_schedules (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  name TEXT NOT NULL,
  percentage_bps INTEGER NOT NULL DEFAULT 200,
  fixed_fee_credits BIGINT NOT NULL DEFAULT 0,
  min_fee_credits BIGINT NOT NULL DEFAULT 0,
  max_fee_credits BIGINT,
  refund_fee_on_refund BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_fee_pct_bounds CHECK (percentage_bps >= 0 AND percentage_bps <= 2000),
  CONSTRAINT pay_fee_non_negative CHECK (fixed_fee_credits >= 0 AND min_fee_credits >= 0)
);

INSERT INTO public.pay_fee_schedules (id, version, name, percentage_bps, fixed_fee_credits, min_fee_credits, max_fee_credits, refund_fee_on_refund, active)
VALUES ('fee-default-v1', 'v1', 'Standard Sandbox Merchant Fee (2%)', 200, 0, 0, NULL, FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

-- 2. Merchants
CREATE TABLE IF NOT EXISTS public.pay_merchants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_code TEXT NOT NULL UNIQUE,
  owner_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL UNIQUE REFERENCES public.wallets(id) ON DELETE RESTRICT,
  business_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  website_url TEXT NOT NULL DEFAULT '',
  logo_url TEXT NOT NULL DEFAULT '',
  contact_email TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'AI_APPLICATION',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  fee_schedule_id TEXT NOT NULL REFERENCES public.pay_fee_schedules(id) ON DELETE RESTRICT,
  verified_commercial BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_merchants_status_valid CHECK (status IN ('PENDING', 'ACTIVE', 'SUSPENDED', 'CLOSED')),
  CONSTRAINT pay_merchants_env_valid CHECK (environment IN ('SANDBOX', 'LIVE')),
  CONSTRAINT pay_merchants_owner_name_unique UNIQUE (owner_user_id, business_name)
);

-- 3. Merchant Members
CREATE TABLE IF NOT EXISTS public.pay_merchant_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'OWNER',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_merchant_members_unique UNIQUE (merchant_id, user_id),
  CONSTRAINT pay_merchant_members_role_valid CHECK (role IN ('OWNER', 'ADMIN', 'DEVELOPER', 'VIEWER'))
);

-- 4. Payment Links
CREATE TABLE IF NOT EXISTS public.pay_payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  product_name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  amount_credits BIGINT NOT NULL,
  reusable BOOLEAN NOT NULL DEFAULT TRUE,
  reference TEXT NOT NULL DEFAULT '',
  success_url TEXT NOT NULL DEFAULT '',
  cancel_url TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_links_amount_positive CHECK (amount_credits > 0),
  CONSTRAINT pay_links_env_valid CHECK (environment IN ('SANDBOX', 'LIVE'))
);

-- 5. Payment Intents
CREATE TABLE IF NOT EXISTS public.pay_payment_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_reference TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  payment_link_id UUID REFERENCES public.pay_payment_links(id) ON DELETE SET NULL,
  customer_user_id UUID REFERENCES public.profiles(id) ON DELETE RESTRICT,
  customer_wallet_id UUID REFERENCES public.wallets(id) ON DELETE RESTRICT,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  amount_credits BIGINT NOT NULL,
  fee_credits BIGINT NOT NULL DEFAULT 0,
  merchant_net_credits BIGINT NOT NULL DEFAULT 0,
  refunded_credits BIGINT NOT NULL DEFAULT 0,
  fee_schedule_id TEXT NOT NULL REFERENCES public.pay_fee_schedules(id) ON DELETE RESTRICT,
  fee_percentage_bps INTEGER NOT NULL DEFAULT 200,
  fee_refund_policy BOOLEAN NOT NULL DEFAULT FALSE,
  description TEXT NOT NULL DEFAULT '',
  merchant_reference TEXT NOT NULL DEFAULT '',
  success_url TEXT NOT NULL DEFAULT '',
  cancel_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'REQUIRES_AUTHORIZATION',
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  authorized_at TIMESTAMPTZ,
  captured_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_intents_unique_idem UNIQUE (merchant_id, idempotency_key),
  CONSTRAINT pay_intents_amounts_valid CHECK (
    amount_credits > 0 AND fee_credits >= 0 AND merchant_net_credits >= 0 AND
    refunded_credits >= 0 AND refunded_credits <= amount_credits
  ),
  CONSTRAINT pay_intents_status_valid CHECK (
    status IN (
      'CREATED', 'REQUIRES_AUTHORIZATION', 'AUTHORIZED', 'CAPTURED',
      'FAILED', 'CANCELLED', 'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED',
      'RECONCILIATION_REQUIRED'
    )
  )
);

CREATE INDEX IF NOT EXISTS idx_pay_intents_merchant ON public.pay_payment_intents (merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_intents_customer ON public.pay_payment_intents (customer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pay_intents_status ON public.pay_payment_intents (status, expires_at);

-- 6. Immutable Payment Events
CREATE TABLE IF NOT EXISTS public.pay_payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id UUID NOT NULL REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  from_state TEXT,
  to_state TEXT NOT NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Authorizations
CREATE TABLE IF NOT EXISTS public.pay_authorizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id UUID NOT NULL UNIQUE REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  customer_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  customer_wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  reserved_credits BIGINT NOT NULL,
  lock_journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_auth_status_valid CHECK (status IN ('ACTIVE', 'CAPTURED', 'RELEASED'))
);

-- 8. Captures
CREATE TABLE IF NOT EXISTS public.pay_captures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  capture_reference TEXT NOT NULL UNIQUE,
  payment_intent_id UUID NOT NULL UNIQUE REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  gross_credits BIGINT NOT NULL,
  fee_credits BIGINT NOT NULL,
  merchant_net_credits BIGINT NOT NULL,
  capture_journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  customer_transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  merchant_transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_captures_balanced CHECK (gross_credits = fee_credits + merchant_net_credits)
);

-- 9. Refunds
CREATE TABLE IF NOT EXISTS public.pay_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  refund_reference TEXT NOT NULL UNIQUE,
  payment_intent_id UUID NOT NULL REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  amount_credits BIGINT NOT NULL,
  fee_refunded_credits BIGINT NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  reversal_journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_refunds_unique_idem UNIQUE (payment_intent_id, idempotency_key),
  CONSTRAINT pay_refunds_amount_positive CHECK (amount_credits > 0 AND fee_refunded_credits >= 0)
);

-- 10. Invoices
CREATE TABLE IF NOT EXISTS public.pay_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  payment_intent_id UUID NOT NULL UNIQUE REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  amount_credits BIGINT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at TIMESTAMPTZ,
  CONSTRAINT pay_invoices_status_valid CHECK (status IN ('OPEN', 'PAID', 'VOID', 'REFUNDED'))
);

-- 11. API Keys (SHA-256 hashed, never plaintext)
CREATE TABLE IF NOT EXISTS public.pay_api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE CASCADE,
  environment TEXT NOT NULL DEFAULT 'SANDBOX',
  label TEXT NOT NULL DEFAULT 'Sandbox Secret Key',
  publishable_key TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes JSONB NOT NULL DEFAULT '["payments:read","payments:write","refunds:write","webhooks:manage"]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_api_keys_env_valid CHECK (environment IN ('SANDBOX', 'LIVE'))
);

-- 12. Webhook Endpoints
CREATE TABLE IF NOT EXISTS public.pay_webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  events JSONB NOT NULL DEFAULT '["payment.created","payment.authorized","payment.captured","payment.failed","payment.cancelled","payment.expired","payment.refunded","settlement.completed"]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 13. Event Outbox
CREATE TABLE IF NOT EXISTS public.pay_event_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_outbox_status_valid CHECK (status IN ('PENDING', 'DISPATCHED', 'FAILED'))
);

-- 14. Webhook Deliveries
CREATE TABLE IF NOT EXISTS public.pay_webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  outbox_event_id UUID NOT NULL REFERENCES public.pay_event_outbox(id) ON DELETE CASCADE,
  endpoint_id UUID NOT NULL REFERENCES public.pay_webhook_endpoints(id) ON DELETE CASCADE,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  response_body TEXT NOT NULL DEFAULT '',
  signature_header TEXT NOT NULL DEFAULT '',
  timestamp_header TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING',
  last_error TEXT NOT NULL DEFAULT '',
  next_retry_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT pay_delivery_status_valid CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED', 'BLOCKED_SSRF'))
);

-- 15. Settlements
CREATE TABLE IF NOT EXISTS public.pay_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_reference TEXT NOT NULL UNIQUE,
  merchant_id UUID NOT NULL REFERENCES public.pay_merchants(id) ON DELETE RESTRICT,
  payment_intent_id UUID NOT NULL REFERENCES public.pay_payment_intents(id) ON DELETE RESTRICT,
  gross_credits BIGINT NOT NULL,
  fee_credits BIGINT NOT NULL,
  net_credits BIGINT NOT NULL,
  journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'COMPLETED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 16. Audit Logs
CREATE TABLE IF NOT EXISTS public.pay_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id UUID REFERENCES public.pay_merchants(id) ON DELETE SET NULL,
  actor_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'INFO',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Row Level Security
ALTER TABLE public.pay_fee_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_merchants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_merchant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_payment_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_payment_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_captures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_audit_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY pay_fee_schedules_read ON public.pay_fee_schedules FOR SELECT USING (TRUE);
CREATE POLICY pay_merchants_member_read ON public.pay_merchants
  FOR SELECT USING (
    owner_user_id = (SELECT auth.uid())
    OR id IN (SELECT merchant_id FROM public.pay_merchant_members WHERE user_id = (SELECT auth.uid()))
  );
CREATE POLICY pay_intents_party_read ON public.pay_payment_intents
  FOR SELECT USING (
    customer_user_id = (SELECT auth.uid())
    OR merchant_id IN (SELECT id FROM public.pay_merchants WHERE owner_user_id = (SELECT auth.uid()))
  );
