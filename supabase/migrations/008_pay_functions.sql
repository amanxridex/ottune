-- Ottune Pay V1 — Immutability Triggers & Reconciliation View

CREATE OR REPLACE FUNCTION public.prevent_pay_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Pay record in % is immutable', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_pay_events_no_update ON public.pay_payment_events;
CREATE TRIGGER trg_pay_events_no_update
  BEFORE UPDATE ON public.pay_payment_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pay_immutable_mutation();

DROP TRIGGER IF EXISTS trg_pay_events_no_delete ON public.pay_payment_events;
CREATE TRIGGER trg_pay_events_no_delete
  BEFORE DELETE ON public.pay_payment_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pay_immutable_mutation();

DROP TRIGGER IF EXISTS trg_pay_captures_no_update ON public.pay_captures;
CREATE TRIGGER trg_pay_captures_no_update
  BEFORE UPDATE ON public.pay_captures
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pay_immutable_mutation();

DROP TRIGGER IF EXISTS trg_pay_captures_no_delete ON public.pay_captures;
CREATE TRIGGER trg_pay_captures_no_delete
  BEFORE DELETE ON public.pay_captures
  FOR EACH ROW EXECUTE FUNCTION public.prevent_pay_immutable_mutation();

CREATE OR REPLACE VIEW public.pay_ledger_reconciliation AS
SELECT
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:PAY_ESCROW') AS pay_escrow_credits,
  (SELECT COALESCE(SUM(CASE WHEN le.direction = 'CREDIT' THEN le.amount ELSE -le.amount END), 0)
   FROM public.ledger_entries le
   JOIN public.ledger_accounts la ON la.id = le.account_id
   WHERE la.account_code = 'SYS:PAY_FEE') AS pay_fee_credits;
