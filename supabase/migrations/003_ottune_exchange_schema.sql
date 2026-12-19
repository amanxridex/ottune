-- Ottune Exchange V1 — PostgreSQL Schema Migration
-- Extends Ottune Wallet V1 without duplicating wallet balances.
-- All credit quantities and monetary prices/amounts use BIGINT integer base units.

-- 1. Extend ledger_accounts, ledger_journals, and transactions constraints
ALTER TABLE public.ledger_accounts
  DROP CONSTRAINT IF EXISTS ledger_accounts_type_valid;
ALTER TABLE public.ledger_accounts
  ADD CONSTRAINT ledger_accounts_type_valid CHECK (
    account_type IN (
      'USER_ASSET',
      'USER_CASH',
      'SYSTEM_ISSUANCE',
      'SYSTEM_FEE',
      'SYSTEM_ESCROW',
      'SYSTEM_REFUND'
    )
  );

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
      'EXCHANGE_FEE'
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
      'EXCHANGE_SELL'
    )
  );

-- Seed exchange system accounts for INR_MINOR currency accounting
INSERT INTO public.ledger_accounts (account_code, account_type, currency)
VALUES
  ('SYS:FUNDS_ISSUANCE', 'SYSTEM_ISSUANCE', 'INR_MINOR'),
  ('SYS:FUNDS_ESCROW', 'SYSTEM_ESCROW', 'INR_MINOR'),
  ('SYS:EXCHANGE_FEE', 'SYSTEM_FEE', 'INR_MINOR')
ON CONFLICT (account_code) DO NOTHING;

-- 2. Asset Registry (separates Ottune credit from model-specific provider tokens)
CREATE TABLE IF NOT EXISTS public.exchange_assets (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  issuer TEXT NOT NULL,
  unit_definition TEXT NOT NULL,
  transferable BOOLEAN NOT NULL DEFAULT FALSE,
  backing_type TEXT NOT NULL,
  redemption_restrictions TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ,
  available_supply BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_assets_supply_non_negative CHECK (available_supply >= 0),
  CONSTRAINT exchange_assets_status_valid CHECK (status IN ('ACTIVE', 'PAUSED', 'DEPRECATED'))
);

-- 3. Markets
CREATE TABLE IF NOT EXISTS public.exchange_markets (
  id TEXT PRIMARY KEY,
  base_asset_id TEXT NOT NULL REFERENCES public.exchange_assets(id) ON DELETE RESTRICT,
  quote_currency TEXT NOT NULL DEFAULT 'INR',
  quote_unit TEXT NOT NULL DEFAULT 'INR_MINOR',
  price_tick_minor BIGINT NOT NULL DEFAULT 1,
  min_order_credits BIGINT NOT NULL DEFAULT 1,
  max_order_credits BIGINT NOT NULL DEFAULT 100000,
  buyer_fee_bps INTEGER NOT NULL DEFAULT 50,
  seller_fee_bps INTEGER NOT NULL DEFAULT 50,
  default_max_slippage_bps INTEGER NOT NULL DEFAULT 500,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  suspension_reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_markets_tick_positive CHECK (price_tick_minor > 0),
  CONSTRAINT exchange_markets_qty_bounds CHECK (min_order_credits > 0 AND max_order_credits >= min_order_credits),
  CONSTRAINT exchange_markets_fee_bounds CHECK (
    buyer_fee_bps >= 0 AND buyer_fee_bps <= 1000 AND
    seller_fee_bps >= 0 AND seller_fee_bps <= 1000
  ),
  CONSTRAINT exchange_markets_slippage_bounds CHECK (default_max_slippage_bps >= 0 AND default_max_slippage_bps <= 5000),
  CONSTRAINT exchange_markets_status_valid CHECK (status IN ('ACTIVE', 'SUSPENDED', 'CLOSED'))
);

-- 4. Orders (deterministic price-time priority using (price_minor, created_at, seq))
CREATE TABLE IF NOT EXISTS public.exchange_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seq BIGSERIAL NOT NULL,
  order_reference TEXT NOT NULL UNIQUE,
  market_id TEXT NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  side TEXT NOT NULL,
  order_type TEXT NOT NULL,
  limit_price_minor BIGINT,
  max_slippage_bps INTEGER NOT NULL DEFAULT 0,
  quantity BIGINT NOT NULL,
  filled_quantity BIGINT NOT NULL DEFAULT 0,
  remaining_quantity BIGINT NOT NULL,
  reserved_amount BIGINT NOT NULL DEFAULT 0,
  reserved_unit TEXT NOT NULL,
  fee_bps INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'OPEN',
  rejection_reason TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_orders_side_valid CHECK (side IN ('BUY', 'SELL')),
  CONSTRAINT exchange_orders_type_valid CHECK (order_type IN ('LIMIT', 'MARKET')),
  CONSTRAINT exchange_orders_price_valid CHECK (
    (order_type = 'LIMIT' AND limit_price_minor IS NOT NULL AND limit_price_minor > 0) OR
    (order_type = 'MARKET' AND (limit_price_minor IS NULL OR limit_price_minor > 0))
  ),
  CONSTRAINT exchange_orders_qty_valid CHECK (
    quantity > 0 AND
    filled_quantity >= 0 AND
    remaining_quantity >= 0 AND
    filled_quantity + remaining_quantity = quantity
  ),
  CONSTRAINT exchange_orders_reserved_non_negative CHECK (reserved_amount >= 0),
  CONSTRAINT exchange_orders_reserved_unit_valid CHECK (reserved_unit IN ('OTT_CREDIT', 'INR_MINOR')),
  CONSTRAINT exchange_orders_status_valid CHECK (
    status IN ('OPEN', 'PARTIALLY_FILLED', 'FILLED', 'CANCELLED', 'REJECTED', 'EXPIRED')
  ),
  CONSTRAINT exchange_orders_user_idempotency UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_exchange_orders_book_buy
  ON public.exchange_orders (market_id, limit_price_minor DESC, created_at ASC, seq ASC)
  WHERE side = 'BUY' AND status IN ('OPEN', 'PARTIALLY_FILLED');

CREATE INDEX IF NOT EXISTS idx_exchange_orders_book_sell
  ON public.exchange_orders (market_id, limit_price_minor ASC, created_at ASC, seq ASC)
  WHERE side = 'SELL' AND status IN ('OPEN', 'PARTIALLY_FILLED');

CREATE INDEX IF NOT EXISTS idx_exchange_orders_user
  ON public.exchange_orders (user_id, created_at DESC);

-- 5. Reservations (escrow accounting per order)
CREATE TABLE IF NOT EXISTS public.exchange_reservations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL UNIQUE REFERENCES public.exchange_orders(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  reservation_type TEXT NOT NULL,
  unit TEXT NOT NULL,
  locked_amount BIGINT NOT NULL,
  consumed_amount BIGINT NOT NULL DEFAULT 0,
  released_amount BIGINT NOT NULL DEFAULT 0,
  lock_journal_id UUID REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_reservations_type_valid CHECK (reservation_type IN ('CREDITS', 'FUNDS')),
  CONSTRAINT exchange_reservations_amounts_valid CHECK (
    locked_amount >= 0 AND
    consumed_amount >= 0 AND
    released_amount >= 0 AND
    consumed_amount + released_amount <= locked_amount
  ),
  CONSTRAINT exchange_reservations_status_valid CHECK (status IN ('ACTIVE', 'PARTIAL', 'RELEASED', 'CONSUMED'))
);

-- 6. Settlements (immutable settlement headers tying trades to double-entry journals)
CREATE TABLE IF NOT EXISTS public.exchange_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  settlement_reference TEXT NOT NULL UNIQUE,
  market_id TEXT NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  credit_journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  funds_journal_id UUID NOT NULL REFERENCES public.ledger_journals(id) ON DELETE RESTRICT,
  buyer_transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  seller_transaction_id UUID REFERENCES public.transactions(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'SETTLED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_settlements_status_valid CHECK (status IN ('SETTLED', 'FAILED', 'REVERSED'))
);

-- 7. Trades (append-only immutable executed trades)
CREATE TABLE IF NOT EXISTS public.exchange_trades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_reference TEXT NOT NULL UNIQUE,
  market_id TEXT NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  buy_order_id UUID NOT NULL REFERENCES public.exchange_orders(id) ON DELETE RESTRICT,
  sell_order_id UUID NOT NULL REFERENCES public.exchange_orders(id) ON DELETE RESTRICT,
  buyer_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  seller_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  buyer_wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  seller_wallet_id UUID NOT NULL REFERENCES public.wallets(id) ON DELETE RESTRICT,
  settlement_id UUID NOT NULL REFERENCES public.exchange_settlements(id) ON DELETE RESTRICT,
  quantity BIGINT NOT NULL,
  price_minor BIGINT NOT NULL,
  gross_minor BIGINT NOT NULL,
  buyer_fee_minor BIGINT NOT NULL,
  seller_fee_minor BIGINT NOT NULL,
  total_fee_minor BIGINT NOT NULL,
  seller_proceeds_minor BIGINT NOT NULL,
  maker_side TEXT NOT NULL,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_trades_no_self_trade CHECK (buyer_user_id <> seller_user_id),
  CONSTRAINT exchange_trades_amounts_positive CHECK (
    quantity > 0 AND price_minor > 0 AND gross_minor = quantity * price_minor
  ),
  CONSTRAINT exchange_trades_fees_balanced CHECK (
    buyer_fee_minor >= 0 AND
    seller_fee_minor >= 0 AND
    total_fee_minor = buyer_fee_minor + seller_fee_minor AND
    seller_proceeds_minor = gross_minor - seller_fee_minor
  ),
  CONSTRAINT exchange_trades_maker_side_valid CHECK (maker_side IN ('BUY', 'SELL'))
);

CREATE INDEX IF NOT EXISTS idx_exchange_trades_market_time
  ON public.exchange_trades (market_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_exchange_trades_buyer
  ON public.exchange_trades (buyer_user_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_exchange_trades_seller
  ON public.exchange_trades (seller_user_id, executed_at DESC);

-- 8. Exchange Fees (platform revenue ledger)
CREATE TABLE IF NOT EXISTS public.exchange_fees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id TEXT NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  trade_id UUID NOT NULL REFERENCES public.exchange_trades(id) ON DELETE RESTRICT,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  fee_role TEXT NOT NULL,
  fee_bps INTEGER NOT NULL,
  amount_minor BIGINT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_fees_role_valid CHECK (fee_role IN ('BUYER', 'SELLER')),
  CONSTRAINT exchange_fees_amount_non_negative CHECK (amount_minor >= 0)
);

CREATE INDEX IF NOT EXISTS idx_exchange_fees_market_time
  ON public.exchange_fees (market_id, created_at DESC);

-- 9. Price History (derived strictly from real executed trades)
CREATE TABLE IF NOT EXISTS public.exchange_price_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  market_id TEXT NOT NULL REFERENCES public.exchange_markets(id) ON DELETE RESTRICT,
  trade_id UUID NOT NULL UNIQUE REFERENCES public.exchange_trades(id) ON DELETE RESTRICT,
  price_minor BIGINT NOT NULL,
  quantity BIGINT NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_price_history_positive CHECK (price_minor > 0 AND quantity > 0)
);

CREATE INDEX IF NOT EXISTS idx_exchange_price_history_market_time
  ON public.exchange_price_history (market_id, recorded_at DESC);

-- 10. Exchange Audit Logs
CREATE TABLE IF NOT EXISTS public.exchange_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  market_id TEXT REFERENCES public.exchange_markets(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'INFO',
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT exchange_audit_logs_severity_valid CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL'))
);

CREATE INDEX IF NOT EXISTS idx_exchange_audit_logs_market_time
  ON public.exchange_audit_logs (market_id, created_at DESC);

-- Seed V1 sandbox asset and market
INSERT INTO public.exchange_assets (
  id, symbol, name, issuer, unit_definition, transferable, backing_type,
  redemption_restrictions, expires_at, available_supply, status
)
VALUES (
  'OTT_SANDBOX',
  'OTT',
  'Ottune Sandbox Compute Credit',
  'Ottune Internal Ledger (Sandbox)',
  '1 OTT = 1 standardized internal accounting credit (NOT a fixed ratio of any provider raw token)',
  TRUE,
  'SANDBOX_INTERNAL',
  'Eligible for V1 sandbox P2P wallet transfers and Ottune Exchange trading only. Commercial redemption requires Ottune Connect.',
  NULL,
  0,
  'ACTIVE'
)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.exchange_markets (
  id, base_asset_id, quote_currency, quote_unit, price_tick_minor,
  min_order_credits, max_order_credits, buyer_fee_bps, seller_fee_bps,
  default_max_slippage_bps, status
)
VALUES (
  'OTT_SANDBOX-INR',
  'OTT_SANDBOX',
  'INR',
  'INR_MINOR',
  1,
  1,
  100000,
  50,
  50,
  500,
  'ACTIVE'
)
ON CONFLICT (id) DO NOTHING;

-- Row Level Security (RLS)
ALTER TABLE public.exchange_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_markets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_price_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exchange_audit_logs ENABLE ROW LEVEL SECURITY;

-- Public read-only market metadata and executed price history
CREATE POLICY exchange_assets_select_public ON public.exchange_assets FOR SELECT USING (TRUE);
CREATE POLICY exchange_markets_select_public ON public.exchange_markets FOR SELECT USING (TRUE);
CREATE POLICY exchange_price_history_select_public ON public.exchange_price_history FOR SELECT USING (TRUE);

-- Users can read only their own orders, reservations, fees, and trades
CREATE POLICY exchange_orders_select_own ON public.exchange_orders
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

CREATE POLICY exchange_reservations_select_own ON public.exchange_reservations
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

CREATE POLICY exchange_trades_select_participant ON public.exchange_trades
  FOR SELECT USING ((SELECT auth.uid()) = buyer_user_id OR (SELECT auth.uid()) = seller_user_id);

CREATE POLICY exchange_fees_select_own ON public.exchange_fees
  FOR SELECT USING ((SELECT auth.uid()) = user_id);

CREATE POLICY exchange_settlements_select_participant ON public.exchange_settlements
  FOR SELECT USING (
    id IN (
      SELECT settlement_id FROM public.exchange_trades
      WHERE buyer_user_id = (SELECT auth.uid()) OR seller_user_id = (SELECT auth.uid())
    )
  );

CREATE POLICY exchange_audit_logs_select_own ON public.exchange_audit_logs
  FOR SELECT USING ((SELECT auth.uid()) = user_id);
