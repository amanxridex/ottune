# Ottune SDK V1 — Security, Integration & Status Report

## 1. Delivered Packages & Portals
- **TypeScript SDK (`packages/sdk-typescript`)** — `@ottune/sdk` (provisional, unpublished) with `pay`, `paymentLinks`, `merchant`, `webhooks`, and read-only `connect` modules, structured `OttuneError`, timeouts, and idempotency-safe retries.
- **Python SDK (`packages/sdk-python`)** — `ottune` (provisional, unpublished, zero external runtime dependencies) with full payment, link, balance, and HMAC webhook verification support + Flask example & unit tests.
- **React SDK (`packages/sdk-react`)** — `@ottune/react` (browser-safe only: `OttunePayButton`, `CheckoutRedirect`, `PaymentStatus`, `useOttuneCheckout`). Zero secret API keys bundled.
- **OpenAPI 3.1 Spec** — [docs/openapi.yaml](file:///c:/Users/91836/PERSONAL/Ottune/docs/openapi.yaml) documenting only real implemented endpoints.
- **Webhook Delivery Worker** — [src/lib/pay/webhook-worker.ts](file:///c:/Users/91836/PERSONAL/Ottune/src/lib/pay/webhook-worker.ts) with atomic claiming, SSRF protection, `redirect: 'error'`, HMAC-SHA256 signing, exponential backoff retry, and dead-letter handling.
- **Developer Portal & API Playground** — `/developers` (`src/app/developers/page.tsx`) connected from landing page `Ottune SDK` CTA.
- **Reference Third-Party Merchant App** — `/demo-studio` (`src/app/demo-studio/page.tsx`) demonstrating sandbox checkout packages.

## 2. Security Guarantees
- Secret API keys (`ot_sbx_...`) are server-only, SHA-256 hashed in DB, and scanned out of `packages/sdk-react`.
- Financial writes retry only when an explicit `idempotencyKey` is supplied.
- Webhook signatures verified with constant-time HMAC-SHA256 and 300s timestamp replay window.
- Outbound webhooks block private/loopback/metadata IPs and redirects.

## 3. Sandbox vs. Production Status
- **Operational locally (Sandbox):** All four ecosystems (Wallet, Exchange, Connect, Pay), SDK packages, OpenAPI spec, Developer Portal, Playground, and Demo Studio run against local `node:sqlite`.
- **Not published / Deferred:** Packages are **not** published to npm or PyPI; live commercial banking, KYB, external AI credit deposits, and Supabase PostgreSQL deployment remain deferred.
