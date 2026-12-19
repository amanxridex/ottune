# Ottune Connect V1 — Financial Sustainability & Reconciliation Audit

## 1. Universal Denomination vs. Exchange Price vs. Raw Tokens
- **Sandbox contractual denomination (`v1.0-sandbox`)**: `1 OTT = ₹1.00 (100 paise)`.
- **Exchange market price**: Discovered peer-to-peer on `OTT_SANDBOX-INR`; trading does not alter contractual redemption value.
- **Provider tokens**: Estimated dynamically from each destination model's immutable pricing snapshot (input, output, cached, reasoning, batch). No flat universal ratio is assumed.

## 2. Sustainability Invariant (Zero Floating-Point)
Every conversion quote uses exact integer `micro-USD` / `paise` and `BigInt` arithmetic and MUST satisfy:

```
grossBudgetMicroUsd >= estimatedProviderCostMicroUsd
                     + processingFeeMicroUsd (2.00%)
                     + fxCostMicroUsd        (1.50% default)
                     + riskBufferMicroUsd    (2.50%)
                     + platformMarginMicroUsd (3.00% min)
```

Enforced in both [src/lib/connect/pricing-engine.ts](file:///c:/Users/91836/PERSONAL/Ottune/src/lib/connect/pricing-engine.ts) and the PostgreSQL `CHECK` constraint `connect_quotes_sustainability`.

## 3. Sandbox vs. Live Isolation & Reserve Controls
- `SANDBOX` reserve (`res-sandbox-openrouter`): `$100.00` simulated backing for local testing only.
- `LIVE` reserve (`res-live-openrouter`): `$0.00` verified backing, `redemptions_suspended = TRUE`.
- Unknown provider responses move allocations to `RECONCILIATION_REQUIRED` without retrying external transfers or permanently debiting user credits.

## 4. Runtime Note
- Local development uses Node.js `node:sqlite` mirroring `supabase/migrations/001` through `006`.
- Production PostgreSQL migrations are authored and ready in `supabase/migrations/`, but live Supabase RPC deployment has **not** yet been tested against a live Supabase project.
