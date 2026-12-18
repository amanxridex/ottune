# Ottune Wallet V1 — API Reference

All responses follow:
- Success: `{ "ok": true, "data": ... }`
- Error: `{ "ok": false, "error": { "code": "...", "message": "...", "details"?: ... } }`

## Authentication
- `POST /api/auth/register` — Register user, provision unique `OTT-XXXX-XXXX-XXXX` wallet, set HttpOnly session cookie.
- `POST /api/auth/login` — Authenticate email/password (+ optional `totpCode`).
- `POST /api/auth/logout` — Clear session cookie.
- `GET / POST /api/auth/verify-email` — Check status or verify 6-digit email code.

## Wallet & Ledger
- `GET /api/wallet` — Authenticated profile, wallet, security settings, reconciliation, and recent transactions.
- `GET /api/wallet/balance` — Current `availableCredits`, `pendingCredits`, `walletId`, `status`.
- `GET /api/wallet/lookup?address=OTT-...` — Case-insensitive public identity lookup (never returns email/PII).
- `GET /api/wallet/transactions?filter=ALL|PURCHASED|SENT|RECEIVED|PENDING|FAILED|REFUNDED&page=1&pageSize=10` — Paginated history.
- `GET /api/transactions/:id` — Single transaction detail (sender or recipient only).
- `POST /api/wallet/transfer` — Atomic P2P transfer with `Idempotency-Key` and step-up authorization.
- `GET /api/wallet/qr?amount=...` — Standardized `ottune://wallet/receive?address=...` payload + PNG data URL.

## Payments
- `POST /api/payments/create-order` — Server-controlled quote & Razorpay test-mode order creation.
- `GET /api/payments/status?orderReference=...` — Order & transaction status.
- `POST /api/payments/webhook` — HMAC-SHA256 `x-razorpay-signature` verified webhook handler with `provider_event_id` deduplication.

## Settings
- `GET / PATCH /api/profile` — Read or update display name & unique public handle.
- `GET / POST /api/security` — TOTP 2FA setup/enable/disable, step-up threshold, and audit logs.
