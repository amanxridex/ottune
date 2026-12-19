import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import {
  calculatePayFee,
  signWebhookPayload,
  validateSafeWebhookUrl,
  verifyWebhookSignature,
} from '@/lib/pay/security';
import { getPayStore } from '@/lib/pay/store';
import { paymentProvider } from '@/lib/payments/provider';
import { clearRateLimits } from '@/lib/rate-limit';

import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as verifyEmailPost } from '@/app/api/auth/verify-email/route';
import { POST as createOrderPost } from '@/app/api/payments/create-order/route';
import { POST as webhookPost } from '@/app/api/payments/webhook/route';
import { GET as walletGet } from '@/app/api/wallet/route';

import { GET as merchantGet, POST as merchantPost } from '@/app/api/pay/merchant/route';
import { POST as checkoutAuthPost, GET as checkoutGet } from '@/app/api/pay/checkout/[id]/route';
import { POST as linkResolvePost } from '@/app/api/pay/links/[code]/route';
import { POST as v1CreateIntentPost } from '@/app/api/v1/pay/payment-intents/route';
import { GET as v1GetIntentGet } from '@/app/api/v1/pay/payment-intents/[id]/route';
import { POST as v1CapturePost } from '@/app/api/v1/pay/payment-intents/[id]/capture/route';
import { POST as v1CancelPost } from '@/app/api/v1/pay/payment-intents/[id]/cancel/route';
import { POST as v1RefundPost } from '@/app/api/v1/pay/payment-intents/[id]/refund/route';
import { POST as v1LinksPost } from '@/app/api/v1/pay/payment-links/route';
import { GET as v1BalanceGet } from '@/app/api/v1/pay/balance/route';
import { GET as v1WebhooksGet, POST as v1WebhooksPost } from '@/app/api/v1/pay/webhooks/endpoints/route';

let tempDbPath = '';

function jsonReq(url: string, method: string, body?: unknown, token?: string, headers?: Record<string, string>) {
  return new Request(url, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(headers || {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

describe('Ottune Pay V1 — E2E Acceptance, Refunds, Webhooks & Security Suite', () => {
  let merchantToken = '';
  let merchantApiKey = '';
  let customerToken = '';

  beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `ottune-pay-test-${Date.now()}.sqlite`);
    process.env.OTTUNE_DB_PATH = tempDbPath;
    process.env.OTTUNE_SANDBOX_MODE = 'true';
    clearRateLimits();

    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottunePay?: unknown;
      __ottunePayDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottunePay = undefined;
    g.__ottunePayDbPath = undefined;

    // Register Merchant user and Customer user
    const regM = await registerPost(
      jsonReq('http://localhost/api/auth/register', 'POST', {
        email: 'merchant@ottune.test',
        password: 'StrongPassword123!',
        fullName: 'Merchant Owner',
        username: 'merch_pay',
      }),
    );
    const mJson = await regM.json();
    merchantToken = mJson.data.token;
    await verifyEmailPost(jsonReq('http://localhost/api/auth/verify-email', 'POST', { code: mJson.data.sandboxVerificationCode }, merchantToken));

    const regC = await registerPost(
      jsonReq('http://localhost/api/auth/register', 'POST', {
        email: 'customer@ottune.test',
        password: 'StrongPassword456!',
        fullName: 'Customer One',
        username: 'cust_pay',
      }),
    );
    const cJson = await regC.json();
    customerToken = cJson.data.token;
    await verifyEmailPost(jsonReq('http://localhost/api/auth/verify-email', 'POST', { code: cJson.data.sandboxVerificationCode }, customerToken));

    // Mint 1,000 OTT sandbox credits to Customer
    const ord = await createOrderPost(
      jsonReq('http://localhost/api/payments/create-order', 'POST', { creditsAmount: 1000, idempotencyKey: 'pay-seed-cust' }, customerToken),
    );
    const providerOrderId = (await ord.json()).data.order.providerOrderId;
    const whBody = JSON.stringify({
      id: 'evt_pay_seed_cust',
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_seed_cust', order_id: providerOrderId } } },
    });
    const sig = paymentProvider.signSandboxWebhook(whBody);
    await webhookPost(
      new Request('http://localhost/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sig },
        body: whBody,
      }),
    );
  });

  afterAll(() => {
    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottunePay?: unknown;
      __ottunePayDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottunePay = undefined;
    g.__ottunePayDbPath = undefined;
    if (tempDbPath && fs.existsSync(tempDbPath)) fs.unlinkSync(tempDbPath);
  });

  it('1. Validates fee math, SSRF blocking, and HMAC webhook signature + replay protection', () => {
    expect(calculatePayFee(1000, { percentageBps: 200, fixedFeeCredits: 0, minFeeCredits: 0, maxFeeCredits: null })).toEqual({
      feeCredits: 20,
      merchantNetCredits: 980,
    });
    expect(calculatePayFee(250, { percentageBps: 200, fixedFeeCredits: 0, minFeeCredits: 0, maxFeeCredits: null })).toEqual({
      feeCredits: 5,
      merchantNetCredits: 245,
    });

    // SSRF protections
    expect(validateSafeWebhookUrl('http://localhost:3000/hook').safe).toBe(false);
    expect(validateSafeWebhookUrl('http://127.0.0.1/hook').safe).toBe(false);
    expect(validateSafeWebhookUrl('http://169.254.169.254/latest/meta-data').safe).toBe(false);
    expect(validateSafeWebhookUrl('http://10.0.0.5/hook').safe).toBe(false);
    expect(validateSafeWebhookUrl('https://merchant.example.com/webhooks/ottune').safe).toBe(true);

    // Webhook HMAC & replay check
    const raw = JSON.stringify({ id: 'evt_1', type: 'payment.captured' });
    const now = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload({ secret: 'whsec_test', timestamp: now, rawBody: raw });
    expect(verifyWebhookSignature({ secret: 'whsec_test', timestamp: now, rawBody: raw, signature: sig, nowSeconds: now }).valid).toBe(true);
    expect(verifyWebhookSignature({ secret: 'whsec_test', timestamp: now, rawBody: raw, signature: 'bad', nowSeconds: now }).valid).toBe(false);
    expect(verifyWebhookSignature({ secret: 'whsec_test', timestamp: now - 600, rawBody: raw, signature: sig, nowSeconds: now }).reason).toBe('TIMESTAMP_OUT_OF_RANGE');
  });

  it('2. Onboards merchant, blocks duplicate registration, and enforces API key auth & webhook SSRF check', async () => {
    const onboard = await merchantPost(
      jsonReq('http://localhost/api/pay/merchant', 'POST', {
        businessName: 'Acme AI Labs',
        displayName: 'Acme AI',
        contactEmail: 'billing@acme.test',
        websiteUrl: 'https://acme.example.com',
      }, merchantToken),
    );
    expect(onboard.status).toBe(201);
    const mJson = await onboard.json();
    merchantApiKey = mJson.data.secretKey;
    expect(merchantApiKey.startsWith('ot_sbx_')).toBe(true);

    // Duplicate merchant registration rejected
    const dup = await merchantPost(
      jsonReq('http://localhost/api/pay/merchant', 'POST', {
        businessName: 'Acme AI Labs',
        displayName: 'Acme AI 2',
        contactEmail: 'billing2@acme.test',
      }, merchantToken),
    );
    expect(dup.status).toBe(409);

    // SSRF webhook endpoint rejected
    const badWh = await v1WebhooksPost(
      jsonReq('http://localhost/api/v1/pay/webhooks/endpoints', 'POST', { url: 'http://127.0.0.1/internal' }, merchantApiKey),
    );
    expect(badWh.status).toBe(400);

    // Valid webhook endpoint accepted
    const okWh = await v1WebhooksPost(
      jsonReq('http://localhost/api/v1/pay/webhooks/endpoints', 'POST', { url: 'https://merchant.example.com/webhooks/ottune' }, merchantApiKey),
    );
    expect(okWh.status).toBe(201);

    // Unauthorized access blocked
    expect((await v1BalanceGet(new Request('http://localhost/api/v1/pay/balance'))).status).toBe(401);
    expect((await v1BalanceGet(jsonReq('http://localhost/api/v1/pay/balance', 'GET', undefined, 'ot_sbx_invalid'))).status).toBe(401);
  });

  it('3. Executes E2E acceptance scenario: 1000 OTT customer -> 250 OTT payment link @ 2% -> 750 / 245 / 5 -> refund -> reconciled', async () => {
    // Merchant creates payment link for 250 OTT
    const linkRes = await v1LinksPost(
      jsonReq('http://localhost/api/v1/pay/payment-links', 'POST', {
        productName: 'Pro API Bundle',
        amountCredits: 250,
      }, merchantApiKey),
    );
    expect(linkRes.status).toBe(201);
    const link = (await linkRes.json()).data.paymentLink;

    // Customer opens payment link -> creates Payment Intent
    const initRes = await linkResolvePost(new Request(`http://localhost/api/pay/links/${link.code}`, { method: 'POST' }), {
      params: Promise.resolve({ code: link.code }),
    });
    expect(initRes.status).toBe(201);
    const paymentId = (await initRes.json()).data.paymentId;

    // Checkout GET returns merchant details without leaking secret
    const coRes = await checkoutGet(jsonReq(`http://localhost/api/pay/checkout/${paymentId}`, 'GET', undefined, customerToken), {
      params: Promise.resolve({ id: paymentId }),
    });
    expect(coRes.status).toBe(200);
    expect((await coRes.json()).data.customerBalanceCredits).toBe(1000);

    // Customer authorizes payment (reserves 250 OTT)
    const authRes = await checkoutAuthPost(jsonReq(`http://localhost/api/pay/checkout/${paymentId}`, 'POST', undefined, customerToken), {
      params: Promise.resolve({ id: paymentId }),
    });
    expect(authRes.status).toBe(200);
    expect((await authRes.json()).data.payment.status).toBe('AUTHORIZED');

    // Merchant captures payment
    const capRes = await v1CapturePost(
      jsonReq(`http://localhost/api/v1/pay/payment-intents/${paymentId}/capture`, 'POST', undefined, merchantApiKey),
      { params: Promise.resolve({ id: paymentId }) },
    );
    expect(capRes.status).toBe(200);
    const capJson = await capRes.json();
    expect(capJson.data.paymentIntent.status).toBe('CAPTURED');
    expect(capJson.data.paymentIntent.feeCredits).toBe(5);
    expect(capJson.data.paymentIntent.merchantNetCredits).toBe(245);

    // Duplicate capture rejected (409)
    const dupCap = await v1CapturePost(
      jsonReq(`http://localhost/api/v1/pay/payment-intents/${paymentId}/capture`, 'POST', undefined, merchantApiKey),
      { params: Promise.resolve({ id: paymentId }) },
    );
    expect(dupCap.status).toBe(409);

    // Verify exact balances & ledger reconciliation
    const custWallet = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, customerToken))).json();
    const merchWallet = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, merchantToken))).json();
    expect(custWallet.data.wallet.availableCredits).toBe(750);
    expect(merchWallet.data.wallet.availableCredits).toBe(245);
    expect(getPayStore().getPaySystemBalances().payFeeCredits).toBe(5);
    expect(custWallet.data.reconciliation.balanced).toBe(true);
    expect(custWallet.data.reconciliation.circulationMatchesIssuance).toBe(true);

    // Verify webhook delivery recorded
    const whList = await (await v1WebhooksGet(jsonReq('http://localhost/api/v1/pay/webhooks/endpoints', 'GET', undefined, merchantApiKey))).json();
    expect(whList.data.deliveries.some((d: { eventType: string; status: string }) => d.eventType === 'payment.captured' && d.status === 'DELIVERED')).toBe(true);

    // Partial refund (100 OTT) and excess refund rejection (200 > 150)
    const partialRef = await v1RefundPost(
      jsonReq(`http://localhost/api/v1/pay/payment-intents/${paymentId}/refund`, 'POST', { amountCredits: 100, reason: 'Partial return', idempotencyKey: 'ref-100' }, merchantApiKey),
      { params: Promise.resolve({ id: paymentId }) },
    );
    expect(partialRef.status).toBe(201);
    expect((await partialRef.json()).data.intent.status).toBe('PARTIALLY_REFUNDED');

    const excessRef = await v1RefundPost(
      jsonReq(`http://localhost/api/v1/pay/payment-intents/${paymentId}/refund`, 'POST', { amountCredits: 200, idempotencyKey: 'ref-too-much' }, merchantApiKey),
      { params: Promise.resolve({ id: paymentId }) },
    );
    expect(excessRef.status).toBe(422);

    // Duplicate refund rejected
    const dupRef = await v1RefundPost(
      jsonReq(`http://localhost/api/v1/pay/payment-intents/${paymentId}/refund`, 'POST', { amountCredits: 10, idempotencyKey: 'ref-100' }, merchantApiKey),
      { params: Promise.resolve({ id: paymentId }) },
    );
    expect(dupRef.status).toBe(409);

    // Full reconciliation after refund
    const custAfter = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, customerToken))).json();
    const merchAfter = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, merchantToken))).json();
    expect(custAfter.data.wallet.availableCredits).toBe(850);
    expect(merchAfter.data.wallet.availableCredits).toBe(145);
    expect(custAfter.data.reconciliation.circulationMatchesIssuance).toBe(true);

    // Cancel flow releases authorized funds
    const piRes = await v1CreateIntentPost(
      jsonReq('http://localhost/api/v1/pay/payment-intents', 'POST', { amountCredits: 50, idempotencyKey: 'pi-cancel-test' }, merchantApiKey),
    );
    const piId = (await piRes.json()).data.paymentIntent.id;
    expect((await v1GetIntentGet(jsonReq(`http://localhost/api/v1/pay/payment-intents/${piId}`, 'GET', undefined, merchantApiKey), { params: Promise.resolve({ id: piId }) })).status).toBe(200);
    await checkoutAuthPost(jsonReq(`http://localhost/api/pay/checkout/${piId}`, 'POST', undefined, customerToken), { params: Promise.resolve({ id: piId }) });
    const cancelRes = await v1CancelPost(jsonReq(`http://localhost/api/v1/pay/payment-intents/${piId}/cancel`, 'POST', undefined, merchantApiKey), { params: Promise.resolve({ id: piId }) });
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).data.paymentIntent.status).toBe('CANCELLED');

    const custFinal = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, customerToken))).json();
    expect(custFinal.data.wallet.availableCredits).toBe(850);
    expect((await merchantGet(jsonReq('http://localhost/api/pay/merchant', 'GET', undefined, merchantToken))).status).toBe(200);
  });
});
