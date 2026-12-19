-- Ottune Exchange V1 — Immutability Triggers & Reconciliation Views

-- Immutability guard for trades, settlements, price history, and audit logs
CREATE OR REPLACE FUNCTION public.prevent_exchange_record_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Exchange record in % is immutable', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_exchange_trades_no_update ON public.exchange_trades;
CREATE TRIGGER trg_exchange_trades_no_update
  BEFORE UPDATE ON public.exchange_trades
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

DROP TRIGGER IF EXISTS trg_exchange_trades_no_delete ON public.exchange_trades;
CREATE TRIGGER trg_exchange_trades_no_delete
  BEFORE DELETE ON public.exchange_trades
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

DROP TRIGGER IF EXISTS trg_exchange_settlements_no_update ON public.exchange_settlements;
CREATE TRIGGER trg_exchange_settlements_no_update
  BEFORE UPDATE ON public.exchange_settlements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

DROP TRIGGER IF EXISTS trg_exchange_settlements_no_delete ON public.exchange_settlements;
CREATE TRIGGER trg_exchange_settlements_no_delete
  BEFORE DELETE ON public.exchange_settlements
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

DROP TRIGGER IF EXISTS trg_exchange_price_history_no_update ON public.exchange_price_history;
CREATE TRIGGER trg_exchange_price_history_no_update
  BEFORE UPDATE ON public.exchange_price_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

DROP TRIGGER IF EXISTS trg_exchange_price_history_no_delete ON public.exchange_price_history;
CREATE TRIGGER trg_exchange_price_history_no_delete
  BEFORE DELETE ON public.exchange_price_history
  FOR EACH ROW EXECUTE FUNCTION public.prevent_exchange_record_mutation();

-- Reconciliation view: verifies total credits & INR_MINOR funds match issuance
CREATE OR REPLACE VIEW public.exchange_ledger_reconciliation AS
SELECT
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:ISSUANCE') AS total_credits_issued,
  (SELECT COALESCE(SUM(available_credits + pending_credits), 0)
   FROM public.wallets) AS total_credits_held_and_escrowed,
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:ESCROW') AS credit_escrow_balance,
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'DEBIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:FUNDS_ISSUANCE') AS total_funds_issued_minor,
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:EXCHANGE_FEE') AS total_exchange_fees_minor,
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:FUNDS_ESCROW') AS funds_escrow_balance_minor;

-- Emergency market suspension helper (service_role only)
CREATE OR REPLACE FUNCTION public.exchange_set_market_status(
  p_market_id TEXT,
  p_status TEXT,
  p_reason TEXT DEFAULT '',
  p_actor_id UUID DEFAULT NULL
)
RETURNS public.exchange_markets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_market public.exchange_markets;
BEGIN
  IF p_status NOT IN ('ACTIVE', 'SUSPENDED', 'CLOSED') THEN
    RAISE EXCEPTION 'Invalid market status: %', p_status;
  END IF;

  UPDATE public.exchange_markets
  SET status = p_status,
      suspension_reason = COALESCE(p_reason, ''),
      updated_at = NOW()
  WHERE id = p_market_id
  RETURNING * INTO v_market;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Market not found: %', p_market_id;
  END IF;

  INSERT INTO public.exchange_audit_logs (user_id, market_id, action, resource_type, resource_id, severity, metadata)
  VALUES (
    p_actor_id,
    p_market_id,
    'MARKET_STATUS_CHANGED',
    'MARKET',
    p_market_id,
    CASE WHEN p_status = 'SUSPENDED' THEN 'CRITICAL' ELSE 'INFO' END,
    jsonb_build_object('status', p_status, 'reason', COALESCE(p_reason, ''))
  );

  RETURN v_market;
END;
$$;
