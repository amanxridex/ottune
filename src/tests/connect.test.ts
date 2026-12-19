import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import { parseUsdPerTokenToPer1mMicroUsd } from '@/lib/connect/adapters';
import { computeSustainableConversionQuote } from '@/lib/connect/pricing-engine';
import { getConnectStore } from '@/lib/connect/store';
import type { ProviderAdapter } from '@/lib/connect/types';
import { paymentProvider } from '@/lib/payments/provider';
import { clearRateLimits } from '@/lib/rate-limit';

import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as verifyEmailPost } from '@/app/api/auth/verify-email/route';
import { POST as createOrderPost } from '@/app/api/payments/create-order/route';
import { POST as webhookPost } from '@/app/api/payments/webhook/route';

import { GET as providersGet } from '@/app/api/connect/providers/route';
import { GET as providerByIdGet } from '@/app/api/connect/providers/[id]/route';
import { GET as modelsGet } from '@/app/api/connect/models/route';
import { GET as pricingGet } from '@/app/api/connect/pricing/route';
import { POST as quotesPost } from '@/app/api/connect/quotes/route';
import { GET as quoteByIdGet } from '@/app/api/connect/quotes/[id]/route';
import { GET as allocationsGet, POST as allocationsPost } from '@/app/api/connect/allocations/route';
import { GET as settlementsGet } from '@/app/api/connect/settlements/route';
import { GET as adminReservesGet } from '@/app/api/connect/admin/reserves/route';
import { POST as adminSyncPost } from '@/app/api/connect/admin/pricing/sync/route';
import { POST as adminReconcilePost } from '@/app/api/connect/admin/reconcile/route';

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

function makeFakeAdapter(outcome: 'SETTLED' | 'FAILED' | 'UNKNOWN'): ProviderAdapter {
  return {
    providerId: 'openrouter',
    displayName: 'OpenRouter Test Adapter',
    getCapabilities: () => ({
      listModels: false,
      syncPricing: false,
      lookupBalance: false,
      directAccountDeposit: false,
      sandboxRedemption: true,
      liveAuthorizedRedemption: false,
    }),
    getModels: async () => [],
    getPricing: async () => ({ available: false, source: 'test', notes: '' }),
    getBalance: async () => ({ available: false, balanceMicroUsd: null, source: 'test' }),
    verifyConnection: async () => ({ status: 'SANDBOX', verified: false, details: 'test' }),
    createRedemptionQuote: async () => ({ supported: true }),
    executeAuthorizedRedemption: async () => ({
      outcome,
      externalReference: outcome === 'SETTLED' ? `TEST-${crypto.randomBytes(3).toString('hex')}` : null,
      message: `Simulated ${outcome}`,
    }),
    getSettlementStatus: async () => ({ status: outcome === 'SETTLED' ? 'SETTLED' : 'FAILED', details: 'test' }),
    reconcileSettlement: async () => ({ matched: outcome === 'SETTLED', details: 'test' }),
  };
}

describe('Ottune Connect V1 — Pricing, Sustainability, State Machine & Reconciliation Suite', () => {
  let token = '';
  let userId = '';

  beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `ottune-connect-test-${Date.now()}.sqlite`);
    process.env.OTTUNE_DB_PATH = tempDbPath;
    process.env.OTTUNE_SANDBOX_MODE = 'true';
    process.env.OTTUNE_ADMIN_SECRET = 'connect-admin-secret';
    clearRateLimits();

    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottuneExchange?: unknown;
      __ottuneConnect?: unknown;
      __ottuneConnectDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottuneExchange = undefined;
    g.__ottuneConnect = undefined;
    g.__ottuneConnectDbPath = undefined;

    const reg = await registerPost(
      jsonReq('http://localhost/api/auth/register', 'POST', {
        email: 'connect@ottune.test',
        password: 'StrongPassword123!',
        fullName: 'Connect Tester',
        username: 'connect_usr',
      }),
    );
    expect(reg.status).toBe(201);
    const regJson = await reg.json();
    token = regJson.data.token;
    userId = regJson.data.profile.id;

    await verifyEmailPost(
      jsonReq('http://localhost/api/auth/verify-email', 'POST', { code: regJson.data.sandboxVerificationCode }, token),
    );

    // Mint 1,000 OTT sandbox credits via verified payment webhook
    const ord = await createOrderPost(
      jsonReq('http://localhost/api/payments/create-order', 'POST', { creditsAmount: 1000, idempotencyKey: 'cnt-seed-1' }, token),
    );
    const providerOrderId = (await ord.json()).data.order.providerOrderId;
    const whBody = JSON.stringify({
      id: 'evt_connect_seed',
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_connect_seed', order_id: providerOrderId } } },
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
      __ottuneConnect?: unknown;
      __ottuneConnectDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottuneConnect = undefined;
    g.__ottuneConnectDbPath = undefined;
    if (tempDbPath && fs.existsSync(tempDbPath)) fs.unlinkSync(tempDbPath);
  });

  it('1. Enforces exact integer arithmetic, different model pricing, and loss-making quote rejection', () => {
    expect(parseUsdPerTokenToPer1mMicroUsd('0.00000015')).toBe(150_000);
    expect(parseUsdPerTokenToPer1mMicroUsd('0.000015')).toBe(15_000_000);
    expect(parseUsdPerTokenToPer1mMicroUsd('invalid')).toBe(0);

    const store = getConnectStore();
    const fx = store.getLatestFxRate('USD', 'INR')!;
    const econ = store.listModels('openrouter').find((m) => m.id === 'or-sandbox-economy')!.latestPrice!;
    const frontier = store.listModels('openrouter').find((m) => m.id === 'or-sandbox-frontier')!.latestPrice!;

    const qEcon = computeSustainableConversionQuote({
      creditsAmount: 100,
      redemptionValueMinorInr: 100,
      fx,
      priceSnapshot: econ,
      usageType: 'STANDARD',
    });
    const qFrontier = computeSustainableConversionQuote({
      creditsAmount: 100,
      redemptionValueMinorInr: 100,
      fx,
      priceSnapshot: frontier,
      usageType: 'STANDARD',
    });

    // Economy model MUST yield strictly more estimated tokens than expensive frontier model
    expect(qEcon.estimatedInputTokens).toBeGreaterThan(qFrontier.estimatedInputTokens * 10);
    expect(qEcon.providerBudgetMicroUsd).toBeGreaterThanOrEqual(
      qEcon.estimatedProviderCostMicroUsd +
        qEcon.processingFeeMicroUsd +
        qEcon.fxCostMicroUsd +
        qEcon.riskBufferMicroUsd +
        qEcon.platformMarginMicroUsd,
    );

    // Loss-making quote override MUST be rejected
    expect(() =>
      computeSustainableConversionQuote({
        creditsAmount: 100,
        redemptionValueMinorInr: 100,
        fx,
        priceSnapshot: econ,
        usageType: 'STANDARD',
        overrideProviderCostMicroUsd: qEcon.providerBudgetMicroUsd + 1,
      }),
    ).toThrow('LOSS_MAKING_QUOTE');

    // Expired snapshot MUST be rejected
    expect(() =>
      computeSustainableConversionQuote({
        creditsAmount: 100,
        redemptionValueMinorInr: 100,
        fx,
        priceSnapshot: { ...econ, expiresAt: new Date(Date.now() - 1000).toISOString() },
        usageType: 'STANDARD',
      }),
    ).toThrow('PRICING_SNAPSHOT_EXPIRED');
  });

  it('2. Protects admin endpoints, validates pricing imports, and isolates unavailable providers', async () => {
    const pRes = await providersGet();
    expect(pRes.status).toBe(200);
    const pJson = await pRes.json();
    const openai = pJson.data.providers.find((p: { id: string }) => p.id === 'openai');
    const openrouter = pJson.data.providers.find((p: { id: string }) => p.id === 'openrouter');
    expect(openai.integrationStatus).toBe('UNAVAILABLE');
    expect(openrouter.creditDepositSupported).toBe(false);

    const detailRes = await providerByIdGet(new Request('http://localhost'), { params: Promise.resolve({ id: 'openrouter' }) });
    expect(detailRes.status).toBe(200);
    expect((await modelsGet(new Request('http://localhost/api/connect/models'))).status).toBe(200);
    expect((await pricingGet(new Request('http://localhost/api/connect/pricing'))).status).toBe(200);

    // Unauthorized admin access blocked
    expect((await adminReservesGet(new Request('http://localhost/api/connect/admin/reserves'))).status).toBe(403);
    const reservesRes = await adminReservesGet(
      jsonReq('http://localhost/api/connect/admin/reserves', 'GET', undefined, undefined, {
        'x-ottune-admin-secret': 'connect-admin-secret',
      }),
    );
    expect(reservesRes.status).toBe(200);
    const reserves = (await reservesRes.json()).data.reserves;
    const liveRes = reserves.find((r: { environment: string }) => r.environment === 'LIVE');
    expect(liveRes.verifiedReserveMicroUsd).toBe(0);
    expect(liveRes.redemptionsSuspended).toBe(true);

    // Invalid pricing rejected
    const badImport = await adminSyncPost(
      jsonReq(
        'http://localhost/api/connect/admin/pricing/sync',
        'POST',
        {
          providerId: 'openai',
          manualImport: { modelSlug: 'bad', displayName: 'Bad', inputPricePer1mMicroUsd: 0, outputPricePer1mMicroUsd: 0 },
        },
        undefined,
        { 'x-ottune-admin-secret': 'connect-admin-secret' },
      ),
    );
    expect(badImport.status).toBe(400);

    // Valid admin import succeeds
    const okImport = await adminSyncPost(
      jsonReq(
        'http://localhost/api/connect/admin/pricing/sync',
        'POST',
        {
          providerId: 'openai',
          manualImport: {
            modelSlug: 'admin-ref-1',
            displayName: 'OpenAI Admin Ref',
            inputPricePer1mMicroUsd: 250_000,
            outputPricePer1mMicroUsd: 1_000_000,
          },
        },
        undefined,
        { 'x-ottune-admin-secret': 'connect-admin-secret' },
      ),
    );
    expect(okImport.status).toBe(201);

    // Unsupported provider transfer rejected
    const unsupportedQuote = await quotesPost(
      jsonReq('http://localhost/api/connect/quotes', 'POST', {
        providerId: 'openai',
        modelId: 'openai:admin-ref-1',
        creditsAmount: 50,
      }, token),
    );
    expect(unsupportedQuote.status).toBe(422);
  });

  it('3. Executes sandbox settlement, deduplicates retries, handles insufficient balance, and preserves immutable snapshots', async () => {
    const qRes = await quotesPost(
      jsonReq('http://localhost/api/connect/quotes', 'POST', {
        providerId: 'openrouter',
        modelId: 'or-sandbox-economy',
        creditsAmount: 100,
      }, token),
    );
    expect(qRes.status).toBe(201);
    const quote = (await qRes.json()).data.quote;
    expect((await quoteByIdGet(jsonReq('http://localhost', 'GET', undefined, token), { params: Promise.resolve({ id: quote.id }) })).status).toBe(200);

    // Successful sandbox settlement
    const aRes = await allocationsPost(
      jsonReq('http://localhost/api/connect/allocations', 'POST', { quoteId: quote.id, idempotencyKey: 'alloc-ok-1' }, token),
    );
    expect(aRes.status).toBe(201);
    const aJson = await aRes.json();
    expect(aJson.data.allocation.state).toBe('SETTLED');
    expect(aJson.data.settlement.status).toBe('SETTLED');

    // Duplicate settlement request returns original
    const dupRes = await allocationsPost(
      jsonReq('http://localhost/api/connect/allocations', 'POST', { quoteId: quote.id, idempotencyKey: 'alloc-ok-1' }, token),
    );
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).data.deduplicated).toBe(true);

    // Insufficient wallet balance rejected
    const bigQuote = await quotesPost(
      jsonReq('http://localhost/api/connect/quotes', 'POST', {
        providerId: 'openrouter',
        modelId: 'or-sandbox-economy',
        creditsAmount: 5000,
      }, token),
    );
    expect(bigQuote.status).toBe(201);
    const bigAlloc = await allocationsPost(
      jsonReq('http://localhost/api/connect/allocations', 'POST', {
        quoteId: (await bigQuote.json()).data.quote.id,
        idempotencyKey: 'alloc-too-big',
      }, token),
    );
    expect(bigAlloc.status).toBe(422);

    // Check allocations & settlements APIs
    expect((await (await allocationsGet(jsonReq('http://localhost', 'GET', undefined, token))).json()).data.allocations).toHaveLength(1);
    expect((await (await settlementsGet(jsonReq('http://localhost', 'GET', undefined, token))).json()).data.settlements).toHaveLength(1);

    // Immutability triggers on price snapshots and settlement events
    const db = (globalThis as unknown as { __ottuneLedger: OttuneLedgerStore }).__ottuneLedger.getDatabase();
    expect(() => db.exec(`UPDATE connect_price_snapshots SET input_price_per_1m_micro_usd = 1`)).toThrow(/immutable/i);
    expect(() => db.exec(`DELETE FROM connect_settlement_events`)).toThrow(/immutable/i);
  });

  it('4. Safely reverses credits on FAILED settlement and flags UNKNOWN response for reconciliation', async () => {
    const store = getConnectStore();

    // FAILED provider settlement -> REVERSED (no credits lost!)
    const failQuote = store.createQuote({
      userId,
      providerId: 'openrouter',
      modelId: 'or-sandbox-economy',
      creditsAmount: 50,
    });
    const failRes = await store.executeAllocation({
      userId,
      quoteId: failQuote.id,
      idempotencyKey: 'alloc-fail-test',
      adapterOverride: makeFakeAdapter('FAILED'),
    });
    expect(failRes.allocation.state).toBe('REVERSED');
    expect(failRes.settlement?.status).toBe('REVERSED');

    // UNKNOWN provider response -> RECONCILIATION_REQUIRED (no auto-retry, no permanent debit)
    const unkQuote = store.createQuote({
      userId,
      providerId: 'openrouter',
      modelId: 'or-sandbox-economy',
      creditsAmount: 25,
    });
    const unkRes = await store.executeAllocation({
      userId,
      quoteId: unkQuote.id,
      idempotencyKey: 'alloc-unk-test',
      adapterOverride: makeFakeAdapter('UNKNOWN'),
    });
    expect(unkRes.allocation.state).toBe('RECONCILIATION_REQUIRED');

    // Reconciliation detects the unreconciled allocation accurately
    const reconRes = await adminReconcilePost(
      jsonReq('http://localhost/api/connect/admin/reconcile', 'POST', { environment: 'SANDBOX' }, undefined, {
        'x-ottune-admin-secret': 'connect-admin-secret',
      }),
    );
    expect(reconRes.status).toBe(200);
    const recon = (await reconRes.json()).data.report;
    expect(recon.status).toBe('DISCREPANCY');
    expect(recon.unreconciledCount).toBe(1);
    expect(recon.escrowCreditsLedger).toBe(25);
  });
});
