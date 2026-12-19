# Ottune Pay V1 — Security, Reconciliation & Merchant Guide

## 1. Security Controls
- **Explicit Customer Authorization:** Merchants cannot debit customer wallets directly; checkout requires authenticated customer approval at `/pay/checkout/[paymentId]`.
- **Hashed API Keys:** Secret keys (`ot_sbx_...`) are SHA-256 hashed in `pay_api_keys` and returned only once upon generation.
- **Scoped Access & Isolation:** Every merchant query is scoped to `merchant_id`; cross-merchant reads/captures/refunds return `403`.
- **Webhook Security:** Outbound URLs are checked by `validateSafeWebhookUrl()` (blocking `localhost`, `127.0.0.1`, `169.254.169.254`, private RFC1918 IPs, and unsafe protocols). Payloads are signed with HMAC-SHA256 over `<timestamp>.<rawBody>` with 300-second replay protection.
- **Immutability Triggers:** `pay_payment_events` and `pay_captures` are append-only immutable records in both SQLite and PostgreSQL migrations.

## 2. Ledger Conservation
Every credit movement balances inside atomic `BEGIN IMMEDIATE` transactions:
- **Authorize:** `DEBIT customer USER_ASSET`, `CREDIT SYS:PAY_ESCROW`
- **Capture (e.g., 250 OTT @ 2%):** `DEBIT SYS:PAY_ESCROW (250)`, `CREDIT merchant USER_ASSET (245)`, `CREDIT SYS:PAY_FEE (5)`
- **Refund:** `DEBIT merchant USER_ASSET`, optional `DEBIT SYS:PAY_FEE` (if policy enables fee refunds), `CREDIT customer USER_ASSET`
- `OttuneLedgerStore.reconcileWallet()` sums `wallets.available_credits + wallets.pending_credits + SYS:PAY_FEE + SYS:CONNECT_SETTLED` and asserts equality against `SYS:ISSUANCE`.

## 3. Sandbox vs. Live Status
- **Operational in V1 (Sandbox):** Merchant onboarding, API key issuance/revocation, payment links, hosted checkout, authorize/capture/cancel/refund state machine, fee calculation, HMAC signing, SSRF protection, durable outbox records, and ledger reconciliation.
- **Simulated / Deferred:** Outbound webhook HTTP dispatch is recorded in `pay_webhook_deliveries` locally; real cash payouts, commercial KYB verification, and live Supabase RPC execution await commercial approval and production deployment.
