-- Ottune Connect V1 — Immutability Triggers & Reconciliation View

CREATE OR REPLACE FUNCTION public.prevent_connect_immutable_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Connect record in % is immutable', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_connect_price_snapshots_no_update ON public.connect_price_snapshots;
CREATE TRIGGER trg_connect_price_snapshots_no_update
  BEFORE UPDATE ON public.connect_price_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_connect_immutable_mutation();

DROP TRIGGER IF EXISTS trg_connect_price_snapshots_no_delete ON public.connect_price_snapshots;
CREATE TRIGGER trg_connect_price_snapshots_no_delete
  BEFORE DELETE ON public.connect_price_snapshots
  FOR EACH ROW EXECUTE FUNCTION public.prevent_connect_immutable_mutation();

DROP TRIGGER IF EXISTS trg_connect_settlement_events_no_update ON public.connect_settlement_events;
CREATE TRIGGER trg_connect_settlement_events_no_update
  BEFORE UPDATE ON public.connect_settlement_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_connect_immutable_mutation();

DROP TRIGGER IF EXISTS trg_connect_settlement_events_no_delete ON public.connect_settlement_events;
CREATE TRIGGER trg_connect_settlement_events_no_delete
  BEFORE DELETE ON public.connect_settlement_events
  FOR EACH ROW EXECUTE FUNCTION public.prevent_connect_immutable_mutation();

CREATE OR REPLACE VIEW public.connect_reserve_health AS
SELECT
  environment,
  currency,
  SUM(verified_reserve_micro_usd) AS total_verified_reserve_micro_usd,
  SUM(reserved_obligation_micro_usd) AS total_reserved_obligation_micro_usd,
  SUM(settled_obligation_micro_usd) AS total_settled_obligation_micro_usd,
  SUM(platform_fee_revenue_micro_usd) AS total_platform_fee_revenue_micro_usd,
  SUM(unreconciled_obligation_micro_usd) AS total_unreconciled_obligation_micro_usd,
  BOOL_OR(redemptions_suspended) AS any_suspended
FROM public.connect_provider_reserves
GROUP BY environment, currency;
