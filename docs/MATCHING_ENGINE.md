# Ottune Exchange V1 — Matching Engine & Pricing Architecture

## 1. Deterministic Price-Time Priority

The matching engine ([src/lib/exchange/engine.ts](file:///c:/Users/91836/PERSONAL/Ottune/src/lib/exchange/engine.ts) and [src/lib/exchange/store.ts](file:///c:/Users/91836/PERSONAL/Ottune/src/lib/exchange/store.ts)) uses **no AI models** and **no floating-point arithmetic**:

- **Buy orders** match resting sell orders ordered by `limit_price_minor ASC, seq ASC` (lowest ask first, earliest order first on ties).
- **Sell orders** match resting buy orders ordered by `limit_price_minor DESC, seq ASC` (highest bid first, earliest order first on ties).
- **Execution price**: Maker's resting limit price (standard price improvement for aggressive limit buyers).
- **Partial fills**: Supported atomically; remaining quantity stays `PARTIALLY_FILLED` in the book until filled or cancelled.
- **Self-trading prevention**: Any resting maker owned by the taker's `user_id` is skipped and logged to `exchange_audit_logs` as `SELF_TRADE_BLOCKED`.
- **Market orders & slippage protection**: Market orders compute a slippage bound from the top of the book (`maxSlippageBps`) and **fail safely (`422 INSUFFICIENT_LIQUIDITY`)** if full quantity cannot be filled within that bound—no unbacked funds are locked and no dangling market order enters the book.

## 2. Double-Entry Settlement & Escrow

All credit and currency movements occur inside a single atomic transaction (`BEGIN IMMEDIATE` in SQLite; PostgreSQL transactions with `FOR UPDATE` in production migrations):

### Credits (`OTT_CREDIT`)
- **Sell escrow lock**: `DEBIT seller USER_ASSET`, `CREDIT SYS:ESCROW` (`seller.available_credits -= qty`, `seller.pending_credits += qty`).
- **Trade settlement**: `DEBIT SYS:ESCROW`, `CREDIT buyer USER_ASSET` (`seller.pending_credits -= fillQty`, `buyer.available_credits += fillQty`).
- **Order cancel**: `DEBIT SYS:ESCROW`, `CREDIT seller USER_ASSET` (`seller.pending_credits -= remQty`, `seller.available_credits += remQty`).

### Purchasing Funds (`INR_MINOR`)
- **Sandbox deposit**: `DEBIT SYS:FUNDS_ISSUANCE`, `CREDIT buyer USER_CASH`.
- **Buy escrow lock**: `DEBIT buyer USER_CASH`, `CREDIT SYS:FUNDS_ESCROW`.
- **Trade settlement**:
  - `DEBIT SYS:FUNDS_ESCROW` = `gross + buyerFee`
  - `CREDIT seller USER_CASH` = `gross - sellerFee`
  - `CREDIT SYS:EXCHANGE_FEE` = `buyerFee + sellerFee`
- **Price improvement / cancel release**: `DEBIT SYS:FUNDS_ESCROW`, `CREDIT buyer USER_CASH`.

Integer fee formula:
```
feeMinor = floor((grossMinor * feeBps + 5000) / 10000)
```

## 3. Critical Pricing Architecture Separation

Ottune Exchange explicitly separates four concepts:
1. **Ottune Credit (`OTT`)** — standardized internal accounting unit.
2. **Provider Token** — model-specific AI usage unit (OpenAI, Gemini, Claude, etc.).
3. **Exchange Price** — market price discovered by bids and asks for eligible transferable credits.
4. **Redemption Cost** — actual commercial cost of purchasing AI capacity.

V1 trades only `OTT_SANDBOX` (eligible sandbox internal credits) on `OTT_SANDBOX-INR`. No universal fixed ratio between `OTT` and raw provider tokens is promised; provider-specific conversion is reserved for **Ottune Connect**.
