# @ottune/sdk

Official TypeScript/JavaScript SDK for Ottune Pay, Merchant Balance, Webhooks, and Ottune Connect (provisional package name — not yet published to npm).

## Quickstart

```ts
import { Ottune } from '@ottune/sdk';

const ottune = new Ottune({
  apiKey: process.env.OTTUNE_SECRET_KEY!,
  baseUrl: process.env.OTTUNE_API_URL || 'http://localhost:3000',
});

const { paymentIntent, checkoutUrl } = await ottune.pay.create(
  { amountCredits: 250, description: 'Pro AI Bundle' },
  { idempotencyKey: 'order-123' },
);
```

## Security
- Never expose `ot_sbx_...` secret keys in browser bundles or React components.
- Financial writes are retried **only** when an explicit `idempotencyKey` is supplied.
- Always verify webhook authenticity with `ottune.webhooks.constructEvent(...)` before fulfilling orders.
