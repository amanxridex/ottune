-- Ottune Wallet V1 — Atomic Double-Entry Ledger & Wallet Functions

-- Immutability guard: prevent UPDATE or DELETE on ledger_entries and ledger_journals
CREATE OR REPLACE FUNCTION public.prevent_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Ledger entries and journals are append-only and immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON public.ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
  BEFORE UPDATE OR DELETE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

DROP TRIGGER IF EXISTS trg_ledger_journals_immutable ON public.ledger_journals;
CREATE TRIGGER trg_ledger_journals_immutable
  BEFORE UPDATE OR DELETE ON public.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION public.prevent_ledger_mutation();

-- Generate cryptographically random non-sequential wallet ID: OTT-XXXX-XXXX-XXXX
CREATE OR REPLACE FUNCTION public.generate_ottune_wallet_id()
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  alphabet CONSTANT TEXT := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  bytes BYTEA := gen_random_bytes(12);
  result TEXT := 'OTT-';
  i INT;
  idx INT;
BEGIN
  FOR i IN 0..11 LOOP
    IF i = 4 OR i = 8 THEN
      result := result || '-';
    END IF;
    idx := (get_byte(bytes, i) % length(alphabet)) + 1;
    result := result || substr(alphabet, idx, 1);
  END LOOP;
  RETURN result;
END;
$$;

-- Provision profile, unique wallet, ledger account, and security settings
CREATE OR REPLACE FUNCTION public.provision_user_wallet(
  p_user_id UUID,
  p_email TEXT,
  p_full_name TEXT DEFAULT '',
  p_email_verified BOOLEAN DEFAULT FALSE
)
RETURNS public.wallets
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_wallet public.wallets;
  v_candidate TEXT;
BEGIN
  INSERT INTO public.profiles (id, email, full_name, email_verified)
  VALUES (p_user_id, LOWER(p_email), p_full_name, p_email_verified)
  ON CONFLICT (id) DO UPDATE
    SET email_verified = EXCLUDED.email_verified OR public.profiles.email_verified,
        updated_at = NOW();

  INSERT INTO public.user_security_settings (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_wallet FROM public.wallets WHERE user_id = p_user_id;
  IF FOUND THEN
    RETURN v_wallet;
  END IF;

  LOOP
    v_candidate := public.generate_ottune_wallet_id();
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.wallets WHERE UPPER(wallet_id) = UPPER(v_candidate));
  END LOOP;

  INSERT INTO public.wallets (user_id, wallet_id)
  VALUES (p_user_id, v_candidate)
  RETURNING * INTO v_wallet;

  INSERT INTO public.ledger_accounts (account_code, wallet_id, account_type)
  VALUES ('WALLET:' || v_wallet.wallet_id, v_wallet.id, 'USER_ASSET');

  RETURN v_wallet;
END;
$$;

-- Atomic P2P transfer with row-level locking (ordered by UUID to avoid deadlocks)
CREATE OR REPLACE FUNCTION public.execute_p2p_transfer(
  p_sender_user_id UUID,
  p_recipient_wallet_id TEXT,
  p_amount BIGINT,
  p_note TEXT,
  p_reference TEXT
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sender public.wallets;
  v_recipient public.wallets;
  v_sender_acc UUID;
  v_recipient_acc UUID;
  v_journal_id UUID;
  v_tx public.transactions;
  v_first_id UUID;
  v_second_id UUID;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Transfer amount must be a positive integer';
  END IF;

  SELECT * INTO v_sender FROM public.wallets WHERE user_id = p_sender_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Sender wallet not found';
  END IF;

  SELECT * INTO v_recipient FROM public.wallets WHERE UPPER(wallet_id) = UPPER(TRIM(p_recipient_wallet_id));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Recipient wallet not found';
  END IF;

  IF v_sender.id = v_recipient.id THEN
    RAISE EXCEPTION 'Self-transfers are not permitted';
  END IF;

  -- Deterministic lock order to prevent deadlocks on concurrent transfers
  v_first_id := LEAST(v_sender.id, v_recipient.id);
  v_second_id := GREATEST(v_sender.id, v_recipient.id);

  PERFORM 1 FROM public.wallets WHERE id = v_first_id FOR UPDATE;
  PERFORM 1 FROM public.wallets WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_sender FROM public.wallets WHERE id = v_sender.id;
  SELECT * INTO v_recipient FROM public.wallets WHERE id = v_recipient.id;

  IF v_sender.status <> 'ACTIVE' OR v_recipient.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'One or both wallets are not active';
  END IF;

  IF v_sender.available_credits < p_amount THEN
    RAISE EXCEPTION 'Insufficient available credits';
  END IF;

  SELECT id INTO v_sender_acc FROM public.ledger_accounts WHERE wallet_id = v_sender.id;
  SELECT id INTO v_recipient_acc FROM public.ledger_accounts WHERE wallet_id = v_recipient.id;

  INSERT INTO public.ledger_journals (reference, journal_type, description)
  VALUES (p_reference, 'TRANSFER', COALESCE(p_note, ''))
  RETURNING id INTO v_journal_id;

  INSERT INTO public.ledger_entries (journal_id, account_id, direction, amount)
  VALUES
    (v_journal_id, v_sender_acc, 'DEBIT', p_amount),
    (v_journal_id, v_recipient_acc, 'CREDIT', p_amount);

  UPDATE public.wallets
  SET available_credits = available_credits - p_amount, updated_at = NOW()
  WHERE id = v_sender.id;

  UPDATE public.wallets
  SET available_credits = available_credits + p_amount, updated_at = NOW()
  WHERE id = v_recipient.id;

  INSERT INTO public.transactions (
    reference, type, status, sender_wallet_id, recipient_wallet_id,
    amount, fee_amount, note, journal_id
  )
  VALUES (
    p_reference, 'TRANSFER', 'COMPLETED', v_sender.id, v_recipient.id,
    p_amount, 0, COALESCE(p_note, ''), v_journal_id
  )
  RETURNING * INTO v_tx;

  RETURN v_tx;
END;
$$;

-- Atomic credit issuance from verified payment order
CREATE OR REPLACE FUNCTION public.credit_wallet_from_payment(
  p_payment_order_id UUID,
  p_provider_payment_id TEXT,
  p_tx_reference TEXT
)
RETURNS public.transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.payment_orders;
  v_wallet public.wallets;
  v_wallet_acc UUID;
  v_issuance_acc UUID;
  v_journal_id UUID;
  v_tx public.transactions;
BEGIN
  SELECT * INTO v_order FROM public.payment_orders WHERE id = p_payment_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment order not found';
  END IF;

  -- Idempotent: if already PAID, return existing transaction
  IF v_order.status = 'PAID' AND v_order.transaction_id IS NOT NULL THEN
    SELECT * INTO v_tx FROM public.transactions WHERE id = v_order.transaction_id;
    RETURN v_tx;
  END IF;

  SELECT * INTO v_wallet FROM public.wallets WHERE id = v_order.wallet_id FOR UPDATE;
  SELECT id INTO v_wallet_acc FROM public.ledger_accounts WHERE wallet_id = v_wallet.id;
  SELECT id INTO v_issuance_acc FROM public.ledger_accounts WHERE account_code = 'SYS:ISSUANCE';

  INSERT INTO public.ledger_journals (reference, journal_type, description)
  VALUES (p_tx_reference, 'PURCHASE', 'Sandbox credit purchase ' || v_order.order_reference)
  RETURNING id INTO v_journal_id;

  INSERT INTO public.ledger_entries (journal_id, account_id, direction, amount)
  VALUES
    (v_journal_id, v_issuance_acc, 'DEBIT', v_order.credits_amount),
    (v_journal_id, v_wallet_acc, 'CREDIT', v_order.credits_amount);

  UPDATE public.wallets
  SET available_credits = available_credits + v_order.credits_amount, updated_at = NOW()
  WHERE id = v_wallet.id;

  INSERT INTO public.transactions (
    reference, type, status, recipient_wallet_id,
    amount, fee_amount, note, journal_id
  )
  VALUES (
    p_tx_reference, 'PURCHASE', 'COMPLETED', v_wallet.id,
    v_order.credits_amount, v_order.fee_minor, 'Credit purchase (' || v_order.provider || ')', v_journal_id
  )
  RETURNING * INTO v_tx;

  UPDATE public.payment_orders
  SET status = 'PAID',
      provider_payment_id = COALESCE(p_provider_payment_id, provider_payment_id),
      transaction_id = v_tx.id,
      updated_at = NOW()
  WHERE id = v_order.id;

  RETURN v_tx;
END;
$$;
