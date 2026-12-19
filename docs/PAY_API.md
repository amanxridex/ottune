# Ottune Pay V1 — API Reference

Standard envelope: `{ "ok": true, "data": ... }` / `{ "ok": false, "error": { "code", "message", "details"? } }`.

## Merchant Versioned API (`/api/v1/pay/*`)
Authenticate with `x-ottune-api-key: ot_sbx_...` (or `Authorization: Bearer ot_sbx_...`) or a merchant owner session cookie.

- `POST /api/v1/pay/payment-intents` (`payments:write`) — Create payment intent with frozen fee schedule & `checkoutUrl`.
- `GET /api/v1/pay/payment-intents/:id` (`payments:read`) — Retrieve payment intent (merchant-isolated).
- `POST /api/v1/pay/payment-intents/:id/capture` (`payments:write`) — Capture authorized credits (`SYS:PAY_ESCROW` → merchant + `SYS:PAY_FEE`).
- `POST /api/v1/pay/payment-intents/:id/cancel` (`payments:write`) — Cancel intent and release any reserved credits.
- `POST /api/v1/pay/payment-intents/:id/refund` (`refunds:write`) — Full or partial refund with idempotency protection.
- `GET /api/v1/pay/transactions` (`payments:read`) — Merchant payment intents and settlement records.
- `GET` / `POST /api/v1/pay/payment-links` (`payments:read` / `payments:write`) — Create/list reusable or one-time payment links.
- `GET /api/v1/pay/balance` (`payments:read`) — Shared Ottune Wallet balance for the merchant.
- `GET` / `POST /api/v1/pay/webhooks/endpoints` (`webhooks:manage`) — Register SSRF-validated webhook endpoints & view deliveries.

## Customer Checkout & Onboarding Endpoints (`/api/pay/*`)
- `GET` / `POST /api/pay/merchant` — Dashboard stats or sandbox merchant onboarding.
- `POST` / `DELETE /api/pay/merchant/keys` — Generate/revoke SHA-256 hashed sandbox API keys.
- `GET` / `POST /api/pay/checkout/:id` — Load checkout details or authorize payment (explicit customer auth required).
- `POST /api/pay/links/:code` — Resolve `/pay/p/[code]` into a new payment intent.
