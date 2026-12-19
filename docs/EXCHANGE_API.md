# Ottune Exchange V1 — API Reference

All responses follow the standard Ottune envelope:
- Success: `{ "ok": true, "data": ... }`
- Error: `{ "ok": false, "error": { "code": "...", "message": "...", "details"?: ... } }`

All prices and monetary amounts use **integer minor currency units** (paise for `INR`). Credit quantities use **integer base units** (`OTT`).

## Public Market Endpoints

### `GET /api/exchange/markets`
Returns active markets, the asset registry (`OTT_SANDBOX`), pricing notice, and `sandboxMode` flag.

### `GET /api/exchange/orderbook?marketId=OTT_SANDBOX-INR&depth=20`
Returns aggregated `bids`, `asks`, `bestBidMinor`, `bestAskMinor`, and `spreadMinor` derived strictly from open/partially filled limit orders.

### `GET /api/exchange/trades?marketId=OTT_SANDBOX-INR&limit=50`
Returns recent executed trades on the market. Pass `?scope=mine` (authenticated) to retrieve the signed-in user's trades with role, fee, and net cash/credit deltas.

### `GET /api/exchange/price-history?marketId=OTT_SANDBOX-INR&limit=100`
Returns chronological executed trade price points derived solely from real settled trades.

## Authenticated Trading & Ledger Endpoints

All endpoints below require an HttpOnly `ottune_session` cookie or `Authorization: Bearer <token>`.

### `GET /api/exchange/orders?marketId=...&status=ACTIVE|OPEN|PARTIALLY_FILLED|FILLED|CANCELLED`
Returns the user's orders along with live `balances` (`availableCredits`, `lockedCredits`, `availableFundsMinor`, `lockedFundsMinor`).

### `POST /api/exchange/orders`
Places a `LIMIT` or `MARKET` `BUY` / `SELL` order with atomic double-entry escrow reservation and immediate deterministic matching.
- Requires `Idempotency-Key` header (or `idempotencyKey` field in body).
- Rate-limited per user + IP.
- Body:
  ```json
  {
    "marketId": "OTT_SANDBOX-INR",
    "side": "BUY",
    "orderType": "LIMIT",
    "quantity": 500,
    "limitPriceMinor": 120,
    "maxSlippageBps": 500
  }
  ```

### `GET /api/exchange/orders/:id`
Returns order details and its associated fills (owner only; returns `403` otherwise).

### `POST /api/exchange/orders/:id/cancel`
Cancels an `OPEN` or `PARTIALLY_FILLED` order (owner only) and atomically releases remaining escrowed credits or funds.

### `GET /api/exchange/settlements?limit=50`
Returns the user's settlement receipts (linking trade ref, credit journal ID, funds journal ID, and wallet transaction IDs) plus live `reconciliation` status.

### `GET /api/exchange/fees?limit=50`
Returns the user's exchange fee records, total paid, and current market fee schedule.

### `POST /api/exchange/sandbox-funds` *(sandbox mode only)*
Adds simulated `INR_MINOR` purchasing funds via balanced double-entry journal (`SYS:FUNDS_ISSUANCE` -> `USER_CASH`). Disabled when `OTTUNE_SANDBOX_MODE=false`.

### `POST /api/exchange/admin/market-status` *(admin secret protected)*
Requires `x-ottune-admin-secret` matching `OTTUNE_ADMIN_SECRET`. Supports emergency suspension (`SUSPENDED`), closing (`CLOSED`), or resuming (`ACTIVE`) a market with audit logging.
