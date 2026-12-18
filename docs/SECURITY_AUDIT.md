# Ottune Wallet V1 — Security & Implementation Audit

## Implemented Controls
- **Unique Non-Sequential Wallet IDs**: Cryptographically random `OTT-XXXX-XXXX-XXXX` with DB-level unique index (`UPPER(wallet_id)`).
- **Double-Entry Ledger**: Append-only `ledger_entries` & `ledger_journals` with DB immutability triggers (`trg_ledger_entries_no_update`, `trg_ledger_entries_no_delete`).
- **Concurrency & Double-Spend Prevention**: Atomic SQLite `BEGIN IMMEDIATE` (and PostgreSQL `FOR UPDATE` deterministic lock ordering) + unique `idempotency_keys`.
- **Payment Integrity**: Server-controlled pricing/limits, HMAC-SHA256 webhook signature verification, `provider_event_id` deduplication, and no trust in unverified browser callbacks.
- **Auth & Step-Up**: `scrypt` password hashing with `timingSafeEqual`, HttpOnly `SameSite=Lax` signed session cookies, optional TOTP 2FA (`otpauth`), step-up threshold enforcement, rate limiting, and audit logging.
- **No PII Leakage**: `/api/wallet/lookup` returns only `walletId`, `username`, `displayName`, and `status`.

## Scope & Sandbox Notice
- All credits in V1 are internal sandbox accounting units (`OTT`).
- Local runtime uses `node:sqlite` mirroring the Supabase PostgreSQL migrations in `supabase/migrations/`.
- Production Supabase RPC wiring requires setting `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` and deploying the SQL migrations to Supabase.
