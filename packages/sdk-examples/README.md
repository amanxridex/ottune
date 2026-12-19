# Ottune SDK Examples — Ottune Demo Studio

A reference third-party merchant integration demonstrating how an AI app connects to **Ottune Pay** using `@ottune/sdk` on the backend and `@ottune/react` on the frontend (never exposing secret keys to the browser).

## Flow
1. User selects a sandbox package in `/demo-studio`.
2. Merchant backend calls `ottune.pay.create({ amountCredits, description }, { idempotencyKey })`.
3. Browser redirects to the returned `checkoutUrl` (`/pay/checkout/[paymentId]`).
4. Customer authenticates and explicitly authorizes payment.
5. Merchant captures and verifies the signed webhook with `ottune.webhooks.constructEvent(...)` before fulfilling the order.
