# Ottune Connect V1 — API Reference

Standard envelope: `{ "ok": true, "data": ... }` / `{ "ok": false, "error": { "code", "message", "details"? } }`.

## Public Catalog & Pricing
- `GET /api/connect/providers` — Provider registry, capabilities matrix, versioned `OTT_SANDBOX` denomination, and disclaimer.
- `GET /api/connect/providers/:id` — Single provider details + models.
- `GET /api/connect/models?providerId=...` — Registered models with latest immutable pricing snapshot.
- `GET /api/connect/pricing?modelId=...` — Immutable pricing snapshots, active FX rate, and credit denomination.

## Authenticated Conversion & Settlement
- `POST /api/connect/quotes` — Generates a server-verified, sustainability-checked conversion quote (expires in 5 minutes).
- `GET /api/connect/quotes/:id` — Fetch quote (owner only).
- `POST /api/connect/allocations` — Reserves credits in `SYS:CONNECT_ESCROW`, submits to adapter, settles or safely reverses (`Idempotency-Key` required).
- `GET /api/connect/allocations` — User's allocation history and durable state machine status.
- `GET /api/connect/settlements` — User's settlement receipts.
- `GET /api/connect/settlements/:id` — Single settlement receipt (owner only).

## Webhooks & Admin (`OTTUNE_ADMIN_SECRET` required)
- `POST /api/connect/webhooks/:provider` — HMAC-SHA256 verified webhook endpoint (`x-ottune-signature`).
- `GET /api/connect/admin/reserves` — Sandbox and Live reserve ledger isolation view.
- `POST /api/connect/admin/pricing/sync` — Triggers OpenRouter catalog sync or verified admin pricing import.
- `POST /api/connect/admin/reconcile` — Runs ledger & reserve reconciliation and records a `connect_reconciliation_runs` snapshot.
