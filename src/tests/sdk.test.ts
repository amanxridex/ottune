import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import { signWebhookPayload } from '@/lib/pay/security';
import { dispatchPendingWebhooks } from '@/lib/pay/webhook-worker';
import { paymentProvider } from '@/lib/payments/provider';
import { clearRateLimits } from '@/lib/rate-limit';
import { Ottune, OttuneError } from '../../packages/sdk-typescript/src/index';

import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as verifyEmailPost } from '@/app/api/auth/verify-email/route';
import { POST as createOrderPost } from '@/app/api/payments/create-order/route';
import { POST as webhookPost } from '@/app/api/payments/webhook/route';
import { POST as merchantPost } from '@/app/api/pay/merchant/route';
import { POST as checkoutAuthPost } from '@/app/api/pay/checkout/[id]/route';
import { POST as v1CreateIntentPost } from '@/app/api/v1/pay/payment-intents/route';
import { GET as v1GetIntentGet } from '@/app/api/v1/pay/payment-intents/[id]/route';
import { POST as v1CapturePost } from '@/app/api/v1/pay/payment-intents/[id]/capture/route';
import { POST as v1CancelPost } from '@/app/api/v1/pay/payment-intents/[id]/cancel/route';
import { POST as v1RefundPost } from '@/app/api/v1/pay/payment-intents/[id]/refund/route';
import { GET as v1LinksGet, POST as v1LinksPost } from '@/app/api/v1/pay/payment-links/route';
import { GET as v1BalanceGet } from '@/app/api/v1/pay/balance/route';
import { GET as v1TxGet } from '@/app/api/v1/pay/transactions/route';
import { GET as connectProvidersGet } from '@/app/api/connect/providers/route';
import { GET as connectPricingGet } from '@/app/api/connect/pricing/route';

let tempDbPath = '';

const mockFetch: typeof fetch = async (input, init) => {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const u = new URL(urlStr);
  const method = (init?.method || 'GET').toUpperCase();
  const req = new Request(urlStr, init);

  if (u.pathname === '/api/v1/pay/payment-intents' && method === 'POST') return v1CreateIntentPost(req);
  if (u.pathname === '/api/v1/pay/balance' && method === 'GET') return v1BalanceGet(req);
  if (u.pathname === '/api/v1/pay/transactions' && method === 'GET') return v1TxGet(req);
  if (u.pathname === '/api/v1/pay/payment-links' && method === 'GET') return v1LinksGet(req);
  if (u.pathname === '/api/v1/pay/payment-links' && method === 'POST') return v1LinksPost(req);
  if (u.pathname === '/api/connect/providers' && method === 'GET') return connectProvidersGet();
  if (u.pathname === '/api/connect/pricing' && method === 'GET') return connectPricingGet(req);

  const intentMatch = u.pathname.match(/^\/api\/v1\/pay\/payment-intents\/([^/]+)$/);
  if (intentMatch && method === 'GET') {
    return v1GetIntentGet(req, { params: Promise.resolve({ id: intentMatch[1] }) });
  }
  const capMatch = u.pathname.match(/^\/api\/v1\/pay\/payment-intents\/([^/]+)\/capture$/);
  if (capMatch && method === 'POST') {
    return v1CapturePost(req, { params: Promise.resolve({ id: capMatch[1] }) });
  }
  const canMatch = u.pathname.match(/^\/api\/v1\/pay\/payment-intents\/([^/]+)\/cancel$/);
  if (canMatch && method === 'POST') {
    return v1CancelPost(req, { params: Promise.resolve({ id: canMatch[1] }) });
  }
  const refMatch = u.pathname.match(/^\/api\/v1\/pay\/payment-intents\/([^/]+)\/refund$/);
  if (refMatch && method === 'POST') {
    return v1RefundPost(req, { params: Promise.resolve({ id: refMatch[1] }) });
  }
  return new Response(JSON.stringify({ ok: false, error: { code: 'NOT_FOUND', message: 'Route not found' } }), { status: 404 });
};

describe('Ottune SDK V1 — Contract, Security & Webhook Worker Suite', () => {
  let apiKey = '';
  let customerToken = '';

  beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `ottune-sdk-test-${Date.now()}.sqlite`);
    process.env.OTTUNE_DB_PATH = tempDbPath;
    process.env.OTTUNE_SANDBOX_MODE = 'true';
    clearRateLimits();

    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottunePay?: unknown;
      __ottunePayDbPath?: string;
      __ottuneConnect?: unknown;
      __ottuneConnectDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottunePay = undefined;
    g.__ottunePayDbPath = undefined;
    g.__ottuneConnect = undefined;
    g.__ottuneConnectDbPath = undefined;

    const regM = await registerPost(new Request('http://localhost/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sdk_merch@ottune.test', password: 'StrongPassword123!', fullName: 'SDK Merchant', username: 'sdk_merch' }),
    }));
    const mJson = await regM.json();
    const mTok = mJson.data.token;
    await verifyEmailPost(new Request('http://localhost/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mTok}` },
      body: JSON.stringify({ code: mJson.data.sandboxVerificationCode }),
    }));

    const onb = await merchantPost(new Request('http://localhost/api/pay/merchant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mTok}` },
      body: JSON.stringify({ businessName: 'Demo Studio', displayName: 'Ottune Demo Studio', contactEmail: 'studio@ottune.test' }),
    }));
    apiKey = (await onb.json()).data.secretKey;

    const regC = await registerPost(new Request('http://localhost/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'sdk_cust@ottune.test', password: 'StrongPassword456!', fullName: 'SDK Customer', username: 'sdk_cust' }),
    }));
    const cJson = await regC.json();
    customerToken = cJson.data.token;
    await verifyEmailPost(new Request('http://localhost/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ code: cJson.data.sandboxVerificationCode }),
    }));

    const ord = await createOrderPost(new Request('http://localhost/api/payments/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ creditsAmount: 1000, idempotencyKey: 'sdk-seed-1' }),
    }));
    const provOrderId = (await ord.json()).data.order.providerOrderId;
    const whBody = JSON.stringify({ id: 'evt_sdk_seed', event: 'payment.captured', payload: { payment: { entity: { id: 'pay_sdk_seed', order_id: provOrderId } } } });
    const sig = paymentProvider.signSandboxWebhook(whBody);
    await webhookPost(new Request('http://localhost/api/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sig },
      body: whBody,
    }));
  });

  afterAll(() => {
    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottunePay?: unknown;
      __ottunePayDbPath?: string;
      __ottuneConnect?: unknown;
      __ottuneConnectDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottunePay = undefined;
    g.__ottunePayDbPath = undefined;
    g.__ottuneConnect = undefined;
    g.__ottuneConnectDbPath = undefined;
    if (tempDbPath && fs.existsSync(tempDbPath)) fs.unlinkSync(tempDbPath);
  });

  it('1. Rejects missing/invalid API keys and scans React SDK for leaked secrets', async () => {
    expect(() => new Ottune({ apiKey: '' })).toThrow(OttuneError);
    const bad = new Ottune({ apiKey: 'ot_sbx_wrong', baseUrl: 'http://localhost', fetchImpl: mockFetch });
    await expect(bad.merchant.getBalance()).rejects.toThrow(OttuneError);

    // React browser package must contain zero secret keys
    const reactSrc = fs.readFileSync(path.resolve(process.cwd(), 'packages/sdk-react/src/index.tsx'), 'utf8');
    expect(reactSrc).not.toMatch(/ot_sbx_/);
    expect(reactSrc).not.toMatch(/OTTUNE_SECRET_KEY/);

    // OpenAPI spec exists and matches implemented versioned paths
    const openapi = fs.readFileSync(path.resolve(process.cwd(), 'docs/openapi.yaml'), 'utf8');
    expect(openapi).toContain('openapi: 3.1.0');
    expect(openapi).toContain('/api/v1/pay/payment-intents');
  });

  it('2. Runs complete Demo Studio merchant lifecycle via @ottune/sdk (create, retrieve, authorize, capture, refund, cancel, links, connect)', async () => {
    const sdk = new Ottune({ apiKey, baseUrl: 'http://localhost', fetchImpl: mockFetch });

    // Create payment intent with idempotency key
    const created = await sdk.pay.create({ amountCredits: 200, description: 'Demo Studio Pack' }, { idempotencyKey: 'sdk-order-1' });
    expect(created.paymentIntent.status).toBe('REQUIRES_AUTHORIZATION');
    expect(created.checkoutUrl).toContain('/pay/checkout/');

    // Duplicate idempotency retry returns same payment
    const dup = await sdk.pay.create({ amountCredits: 200, description: 'Demo Studio Pack' }, { idempotencyKey: 'sdk-order-1' });
    expect(dup.deduplicated).toBe(true);
    expect(dup.paymentIntent.id).toBe(created.paymentIntent.id);

    // Retrieve
    const fetched = await sdk.pay.retrieve(created.paymentIntent.id);
    expect(fetched.paymentIntent.amountCredits).toBe(200);

    // Customer authorizes
    await checkoutAuthPost(
      new Request(`http://localhost/api/pay/checkout/${created.paymentIntent.id}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerToken}` },
      }),
      { params: Promise.resolve({ id: created.paymentIntent.id }) },
    );

    // Merchant captures (200 OTT @ 2% = 196 merchant, 4 fee)
    const captured = await sdk.pay.capture(created.paymentIntent.id);
    expect(captured.paymentIntent.status).toBe('CAPTURED');
    expect(captured.paymentIntent.merchantNetCredits).toBe(196);

    const bal = await sdk.merchant.getBalance();
    expect(bal.availableCredits).toBe(196);

    // Partial refund via SDK
    const ref = await sdk.pay.refund(created.paymentIntent.id, { amountCredits: 50, reason: 'Demo refund' }, { idempotencyKey: 'sdk-ref-1' });
    expect(ref.intent.status).toBe('PARTIALLY_REFUNDED');

    // Payment links
    const link = await sdk.paymentLinks.create({ productName: 'SDK Link', amountCredits: 100 });
    expect(link.paymentLink.code).toBeTruthy();
    expect((await sdk.paymentLinks.list()).links.length).toBe(1);

    // Connect public read-only catalog
    const providers = await sdk.connect.listProviders();
    expect(providers.providers.length).toBeGreaterThanOrEqual(6);

    // Cancel unused intent
    const tempIntent = await sdk.pay.create({ amountCredits: 10 }, { idempotencyKey: 'sdk-cancel-1' });
    const cancelled = await sdk.pay.cancel(tempIntent.paymentIntent.id);
    expect(cancelled.paymentIntent.status).toBe('CANCELLED');

    // Webhook signature verification & replay rejection
    const raw = JSON.stringify({ id: 'evt_sdk_1', type: 'payment.captured' });
    const now = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload({ secret: 'whsec_test', timestamp: now, rawBody: raw });
    const evt = sdk.webhooks.constructEvent<{ type: string }>({ rawBody: raw, signature: sig, timestamp: now, secret: 'whsec_test' });
    expect(evt.type).toBe('payment.captured');
    expect(() => sdk.webhooks.constructEvent({ rawBody: raw, signature: sig, timestamp: now - 600, secret: 'whsec_test' })).toThrow(OttuneError);
  });

  it('3. Verifies webhook worker handles empty queue cleanly', async () => {
    const summary = await dispatchPendingWebhooks();
    expect(summary.claimed).toBe(0);
    expect(summary.delivered).toBe(0);
  });
});
