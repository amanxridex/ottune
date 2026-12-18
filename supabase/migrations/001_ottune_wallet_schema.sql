-- Ottune Wallet V1 — Core Schema Migration
-- Integer base units only (BIGINT) for all credit balances and monetary minor units.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Profiles
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL DEFAULT '',
  username TEXT UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT profiles_username_format CHECK (
    username IS NULL OR username ~ '^[a-z0-9_]{3,24}$'
  )
);

CREATE INDEX IF NOT EXISTS idx_profiles_username_lower ON public.profiles (LOWER(username));

-- 2. Wallets
CREATE TABLE IF NOT EXISTS public.wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  wallet_id TEXT NOT NULL UNIQUE,
  available_credits BIGINT NOT NULL DEFAULT 0,
  pending_credits BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallets_available_non_negative CHECK (available_credits >= 0),
  CONSTRAINT wallets_pending_non_negative CHECK (pending_credits >= 0),
  CONSTRAINT wallets_status_valid CHECK (status IN ('ACTIVE', 'FROZEN', 'CLOSED')),
  CONSTRAINT wallets_public_id_format CHECK (wallet_id ~ '^OTT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_wallets_wallet_id_upper ON public.wallets (UPPER(wallet_id));
CREATE INDEX IF NOT EXISTS idx_wallets_user_id ON public.wallets (user_id);

-- 3. Ledger Accounts (Double-entry chart of accounts)
CREATE TABLE IF NOT EXISTS public.ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_code TEXT NOT NULL UNIQUE,
  wallet_id UUID UNIQUE REFERENCES public.wallets(id) ON DELETE RESTRICT,
  account_type TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'OTT_CREDIT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_accounts_type_valid CHECK (
    account_type IN ('USER_ASSET', 'SYSTEM_ISSUANCE', 'SYSTEM_FEE', 'SYSTEM_ESCROW', 'SYSTEM_REFUND')
  )
);

-- Seed system accounts
INSERT INTO public.ledger_accounts (account_code, account_type)
VALUES
  ('SYS:ISSUANCE', 'SYSTEM_ISSUANCE'),
  ('SYS:FEE', 'SYSTEM_FEE'),
  ('SYS:ESCROW', 'SYSTEM_ESCROW'),
  ('SYS:REFUND', 'SYSTEM_REFUND')
ON CONFLICT (account_code) DO NOTHING;

-- 4. Ledger Journals (Balanced journal headers)
CREATE TABLE IF NOT EXISTS public.ledger_journals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE,
  journal_type TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_journals_type_valid CHECK (
    journal_type IN ('PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL')
  )
);

-- 5. Ledger Entries (Append-only immutable lines)
CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  account_id UUID NOT NULL REFERENCES public.ledger_accounts(id) ON DELETE RESTRICT,
  direction TEXT NOT NULL,
  amount BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_entries_direction_valid CHECK (direction IN ('DEBIT', 'CREDIT')),
  CONSTRAINT ledger_entries_amount_positive CHECK (amount > 0)
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_journal ON public.ledger_entries (journal_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account ON public.ledger_entries (account_id, created_at DESC);

-- 6. Transactions (User-facing transaction records)
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  sender_wallet_id UUID REFERENCES public.wallets(id) ON DELETE RESTRICT,
  recipient_wallet_id UUID REFERENCES public.wallets(id) ON DELETE RESTRICT,
  amount BIGINT NOT NULL,
  fee_amount BIGINT NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  journal_id UUID REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT transactions_type_valid CHECK (type IN ('PURCHASE', 'TRANSFER', 'REFUND', 'REVERSAL')),
  CONSTRAINT transactions_status_valid CHECK (status IN ('PENDING', 'COMPLETED', 'FAILED', 'REFUNDED')),
  CONSTRAINT transactions_amount_positive CHECK (amount > 0),
  CONSTRAINT transactions_fee_non_negative CHECK (fee_amount >= 0)
);

CREATE INDEX IF NOT EXISTS idx_transactions_sender ON public.transactions (sender_wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_recipient ON public.transactions (recipient_wallet_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_status ON public.transactions (status, created_at DESC);

-- 7. Payment Orders
CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_reference TEXT NOT NULL UNIQUE,
  provider TEXT NOT NULL DEFAULT 'razorpay',
  provider_order_id TEXT UNIQUE,
  provider_payment_id TEXT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  credits_amount BIGINT NOT NULL,
  subtotal_minor BIGINT NOT NULL,
  fee_minor BIGINT NOT NULL,
  total_minor BIGINT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL DEFAULT 'CREATED',
  idempotency_key TEXT NOT NULL,
  transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_orders_credits_positive CHECK (credits_amount > 0),
  CONSTRAINT payment_orders_amounts_valid CHECK (subtotal_minor >= 0 AND fee_minor >= 0 AND total_minor > 0),
  CONSTRAINT payment_orders_status_valid CHECK (status IN ('CREATED', 'PENDING', 'PAID', 'FAILED', 'REFUNDED')),
  CONSTRAINT payment_orders_user_idempotency UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_payment_orders_user ON public.payment_orders (user_id, created_at DESC);

-- 8. Payment Events (Webhook audit + deduplication)
CREATE TABLE IF NOT EXISTS public.payment_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  provider_event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL,
  signature_valid BOOLEAN NOT NULL,
  payload JSONB NOT NULL,
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Idempotency Keys
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_status INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  CONSTRAINT idempotency_unique_scope_user_key UNIQUE (scope, user_id, idempotency_key)
);

-- 10. Audit Logs
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT '',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_time ON public.audit_logs (user_id, created_at DESC);

-- 11. User Security Settings
CREATE TABLE IF NOT EXISTS public.user_security_settings (
  user_id UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  totp_secret_encrypted TEXT,
  step_up_threshold BIGINT NOT NULL DEFAULT 1000,
  last_step_up_at TIMESTAMPTZ,
  suspicious_activity_flag BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_security_settings ENABLE ROW LEVEL SECURITY;

-- Users can read/update only their own profile (except email_verified controlled server-side)
CREATE POLICY profiles_select_own ON public.profiles
  FOR SELECT USING (auth.uid() = id);
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE USING (auth.uid() = id);

-- Users can read only their own wallet; direct balance updates from client are forbidden
CREATE POLICY wallets_select_own ON public.wallets
  FOR SELECT USING (auth.uid() = user_id);

-- Users can read transactions where they are sender or recipient
CREATE POLICY transactions_select_own ON public.transactions
  FOR SELECT USING (
    sender_wallet_id IN (SELECT id FROM public.wallets WHERE user_id = auth.uid())
    OR recipient_wallet_id IN (SELECT id FROM public.wallets WHERE user_id = auth.uid())
  );

-- Users can read their own payment orders
CREATE POLICY payment_orders_select_own ON public.payment_orders
  FOR SELECT USING (auth.uid() = user_id);

-- Users can read their own security settings and audit logs
CREATE POLICY security_settings_select_own ON public.user_security_settings
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY audit_logs_select_own ON public.audit_logs
  FOR SELECT USING (auth.uid() = user_id);
