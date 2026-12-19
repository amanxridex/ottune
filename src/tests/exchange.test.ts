import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import { getExchangeStore } from '@/lib/exchange/store';
import { paymentProvider } from '@/lib/payments/provider';
import { clearRateLimits } from '@/lib/rate-limit';

import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as verifyEmailPost } from '@/app/api/auth/verify-email/route';
import { POST as createOrderPost } from '@/app/api/payments/create-order/route';
import { POST as webhookPost } from '@/app/api/payments/webhook/route';
import { GET as walletGet } from '@/app/api/wallet/route';
import { POST as transferPost } from '@/app/api/wallet/transfer/route';

import { GET as marketsGet } from '@/app/api/exchange/markets/route';
import { GET as orderbookGet } from '@/app/api/exchange/orderbook/route';
import { GET as tradesGet } from '@/app/api/exchange/trades/route';
import { GET as priceHistoryGet } from '@/app/api/exchange/price-history/route';
import { GET as ordersGet, POST as ordersPost } from '@/app/api/exchange/orders/route';
import { GET as orderByIdGet } from '@/app/api/exchange/orders/[id]/route';
import { POST as cancelOrderPost } from '@/app/api/exchange/orders/[id]/cancel/route';
import { GET as settlementsGet } from '@/app/api/exchange/settlements/route';
import { GET as feesGet } from '@/app/api/exchange/fees/route';
import { POST as sandboxFundsPost } from '@/app/api/exchange/sandbox-funds/route';
import { POST as marketStatusPost } from '@/app/api/exchange/admin/market-status/route';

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

describe('Ottune Exchange V1 — Matching, Escrow, Settlement & Security Suite', () => {
  let tokenA = '';
  let walletIdA = '';
  let tokenB = '';
  let walletIdB = '';
  let tokenC = '';

  beforeAll(async () => {
    tempDbPath = path.join(os.tmpdir(), `ottune-exchange-test-${Date.now()}.sqlite`);
    process.env.OTTUNE_DB_PATH = tempDbPath;
    process.env.OTTUNE_SANDBOX_MODE = 'true';
    process.env.OTTUNE_ADMIN_SECRET = 'test-admin-secret-123';
    clearRateLimits();

    // Reset cached wallet store so it opens the fresh tempDbPath
    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottuneExchange?: unknown;
      __ottuneExchangeDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottuneExchange = undefined;
    g.__ottuneExchangeDbPath = undefined;

    // Register 3 users: A (seller), B (buyer), C (extra participant for FIFO/auth tests)
    for (const [email, username, fullName, assign] of [
      ['seller@ottune.test', 'seller_ex', 'Seller A', (t: string, w: string) => { tokenA = t; walletIdA = w; }],
      ['buyer@ottune.test', 'buyer_ex', 'Buyer B', (t: string, w: string) => { tokenB = t; walletIdB = w; }],
      ['charlie@ottune.test', 'charlie_ex', 'Charlie C', (t: string) => { tokenC = t; }],
    ] as const) {
      const regRes = await registerPost(
        jsonReq('http://localhost/api/auth/register', 'POST', {
          email,
          password: 'StrongPassword123!',
          fullName,
          username,
        }),
      );
      expect(regRes.status).toBe(201);
      const regJson = await regRes.json();
      assign(regJson.data.token, regJson.data.wallet.walletId);

      const verRes = await verifyEmailPost(
        jsonReq(
          'http://localhost/api/auth/verify-email',
          'POST',
          { code: regJson.data.sandboxVerificationCode },
          regJson.data.token,
        ),
      );
      expect(verRes.status).toBe(200);
    }

    // Mint 1,000 eligible OTT test credits to User A via verified sandbox payment webhook
    const orderRes = await createOrderPost(
      jsonReq(
        'http://localhost/api/payments/create-order',
        'POST',
        { creditsAmount: 1000, idempotencyKey: 'ex-seed-order-a' },
        tokenA,
      ),
    );
    expect(orderRes.status).toBe(201);
    const providerOrderId = (await orderRes.json()).data.order.providerOrderId;
    const webhookBody = JSON.stringify({
      id: 'evt_ex_seed_a',
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_ex_seed_a', order_id: providerOrderId } } },
    });
    const sig = paymentProvider.signSandboxWebhook(webhookBody);
    const whRes = await webhookPost(
      new Request('http://localhost/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': sig },
        body: webhookBody,
      }),
    );
    expect(whRes.status).toBe(200);

    // Deposit ₹2,000 (200,000 paise) sandbox purchasing funds to User B and ₹1,000 to User C
    const depB = await sandboxFundsPost(
      jsonReq('http://localhost/api/exchange/sandbox-funds', 'POST', { amountMinor: 200_000 }, tokenB),
    );
    expect(depB.status).toBe(201);
    const depC = await sandboxFundsPost(
      jsonReq('http://localhost/api/exchange/sandbox-funds', 'POST', { amountMinor: 100_000 }, tokenC),
    );
    expect(depC.status).toBe(201);
  });

  afterAll(() => {
    const g = globalThis as unknown as {
      __ottuneLedger?: OttuneLedgerStore;
      __ottuneExchange?: unknown;
      __ottuneExchangeDbPath?: string;
    };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    g.__ottuneExchange = undefined;
    g.__ottuneExchangeDbPath = undefined;
    if (tempDbPath && fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  });

  it('1. Rejects unauthorized access and fails market order safely when no liquidity exists', async () => {
    const unauth = await ordersGet(new Request('http://localhost/api/exchange/orders'));
    expect(unauth.status).toBe(401);

    const noLiq = await ordersPost(
      jsonReq(
        'http://localhost/api/exchange/orders',
        'POST',
        { side: 'BUY', orderType: 'MARKET', quantity: 10, idempotencyKey: 'no-liq-001' },
        tokenB,
      ),
    );
    expect(noLiq.status).toBe(422);
    expect((await noLiq.json()).error.code).toBe('INSUFFICIENT_LIQUIDITY');

    const mRes = await marketsGet();
    expect(mRes.status).toBe(200);
    const mJson = await mRes.json();
    expect(mJson.data.assets[0].id).toBe('OTT_SANDBOX');
    expect(mJson.data.pricingNotice).toContain('NOT'.toLowerCase() ? 'Ottune Connect' : 'Ottune');
  });

  it('2. Executes core Scenario: A lists 500 OTT @ ₹1.20, B buys 500 OTT, settles atomically with exact fees & reconciliation', async () => {
    // A lists 500 OTT at 120 paise (₹1.20)
    const sellRes = await ordersPost(
      jsonReq(
        'http://localhost/api/exchange/orders',
        'POST',
        {
          side: 'SELL',
          orderType: 'LIMIT',
          quantity: 500,
          limitPriceMinor: 120,
          idempotencyKey: 'core-sell-500',
        },
        tokenA,
      ),
    );
    expect(sellRes.status).toBe(201);
    const sellJson = await sellRes.json();
    expect(sellJson.data.order.status).toBe('OPEN');
    expect(sellJson.data.balances.availableCredits).toBe(500);
    expect(sellJson.data.balances.lockedCredits).toBe(500);

    // Locked credits cannot be transferred via Ottune Wallet!
    const blockedTx = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: walletIdB, amount: 600, idempotencyKey: 'try-steal-escrow' },
        tokenA,
      ),
    );
    expect(blockedTx.status).toBe(422);

    // Duplicate idempotency key returns original order without double-escrowing
    const dupSell = await ordersPost(
      jsonReq(
        'http://localhost/api/exchange/orders',
        'POST',
        {
          side: 'SELL',
          orderType: 'LIMIT',
          quantity: 500,
          limitPriceMinor: 120,
          idempotencyKey: 'core-sell-500',
        },
        tokenA,
      ),
    );
    expect(dupSell.status).toBe(200);
    expect((await dupSell.json()).data.deduplicated).toBe(true);

    // Conflicting payload with same idempotency key returns 409
    const conflictSell = await ordersPost(
      jsonReq(
        'http://localhost/api/exchange/orders',
        'POST',
        {
          side: 'SELL',
          orderType: 'LIMIT',
          quantity: 100,
          limitPriceMinor: 120,
          idempotencyKey: 'core-sell-500',
        },
        tokenA,
      ),
    );
    expect(conflictSell.status).toBe(409);

    // B submits compatible LIMIT BUY for 500 OTT at 120 paise
    const buyRes = await ordersPost(
      jsonReq(
        'http://localhost/api/exchange/orders',
        'POST',
        {
          side: 'BUY',
          orderType: 'LIMIT',
          quantity: 500,
          limitPriceMinor: 120,
          idempotencyKey: 'core-buy-500',
        },
        tokenB,
      ),
    );
    expect(buyRes.status).toBe(201);
    const buyJson = await buyRes.json();
    expect(buyJson.data.order.status).toBe('FILLED');
    expect(buyJson.data.trades).toHaveLength(1);

    const gross = 500 * 120; // 60,000 paise
    const buyerFee = 300; // 0.50% of 60,000
    const sellerFee = 300; // 0.50% of 60,000
    const sellerProceeds = gross - sellerFee; // 59,700

    expect(buyJson.data.trades[0].grossMinor).toBe(gross);
    expect(buyJson.data.trades[0].buyerFeeMinor).toBe(buyerFee);
    expect(buyJson.data.trades[0].sellerFeeMinor).toBe(sellerFee);
    expect(buyJson.data.trades[0].sellerProceedsMinor).toBe(sellerProceeds);
    expect(buyJson.data.balances.availableCredits).toBe(500);
    expect(buyJson.data.balances.availableFundsMinor).toBe(200_000 - gross - buyerFee);

    // Verify User A balances & wallet reconciliation
    const walletA = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, tokenA))).json();
    const walletB = await (await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, tokenB))).json();
    expect(walletA.data.wallet.availableCredits).toBe(500);
    expect(walletA.data.reconciliation.balanced).toBe(true);
    expect(walletB.data.wallet.availableCredits).toBe(500);
    expect(walletB.data.reconciliation.balanced).toBe(true);
    expect(walletA.data.reconciliation.circulationMatchesIssuance).toBe(true);

    // Verify seller proceeds and platform fees via Exchange API
    const stlB = await (await settlementsGet(jsonReq('http://localhost/api/exchange/settlements', 'GET', undefined, tokenB))).json();
    expect(stlB.data.settlements).toHaveLength(1);
    expect(stlB.data.reconciliation.creditsBalanced).toBe(true);
    expect(stlB.data.reconciliation.fundsBalanced).toBe(true);
    expect(stlB.data.reconciliation.totalExchangeFeesMinor).toBe(buyerFee + sellerFee);

    const feesA = await (await feesGet(jsonReq('http://localhost/api/exchange/fees', 'GET', undefined, tokenA))).json();
    expect(feesA.data.totalPaidByUserMinor).toBe(sellerFee);

    const balA = getExchangeStore().getUserBalances((await ordersGet(jsonReq('http://localhost/api/exchange/orders', 'GET', undefined, tokenA))).status === 200 ? walletA.data.profile.id : '');
    expect(balA.availableFundsMinor).toBe(sellerProceeds);
    expect(balA.lockedCredits).toBe(0);
    expect(walletIdA).toMatch(/^OTT-/);

    // Verify public orderbook, recent trades & price history reflect real trade only
    const ob = await (await orderbookGet(new Request('http://localhost/api/exchange/orderbook'))).json();
    expect(ob.data.asks).toHaveLength(0);
    const ph = await (await priceHistoryGet(new Request('http://localhost/api/exchange/price-history'))).json();
    expect(ph.data.points).toHaveLength(1);
    expect(ph.data.points[0].priceMinor).toBe(120);
  });

  it('3. Supports partial fills, price-time priority, price-improvement refunds, and self-trade prevention', async () => {
    // A posts two sell orders: 100 @ 150, then 100 @ 140 (better price should match first)
    const s1 = await (await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'SELL', orderType: 'LIMIT', quantity: 100, limitPriceMinor: 150, idempotencyKey: 'fifo-s1',
      }, tokenA),
    )).json();
    const s2 = await (await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'SELL', orderType: 'LIMIT', quantity: 100, limitPriceMinor: 140, idempotencyKey: 'fifo-s2',
      }, tokenA),
    )).json();
    expect(s1.data.order.status).toBe('OPEN');
    expect(s2.data.order.status).toBe('OPEN');

    // Self-trade prevention: A tries to BUY at 150 -> must stay OPEN, 0 trades
    const selfBuy = await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'BUY', orderType: 'LIMIT', quantity: 50, limitPriceMinor: 150, idempotencyKey: 'self-buy-attempt',
      }, tokenA),
    );
    expect(selfBuy.status).toBe(201);
    const selfBuyJson = await selfBuy.json();
    expect(selfBuyJson.data.trades).toHaveLength(0);
    expect(selfBuyJson.data.order.status).toBe('OPEN');

    // B submits BUY for 150 @ 160 (higher than both sells -> price improvement refunded!)
    const partialRes = await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'BUY', orderType: 'LIMIT', quantity: 150, limitPriceMinor: 160, idempotencyKey: 'partial-buy-150',
      }, tokenB),
    );
    expect(partialRes.status).toBe(201);
    const pJson = await partialRes.json();
    expect(pJson.data.order.status).toBe('FILLED');
    expect(pJson.data.trades).toHaveLength(2);
    // First fill must be 100 @ 140 (better price), second fill 50 @ 150
    expect(pJson.data.trades[0].quantity).toBe(100);
    expect(pJson.data.trades[0].priceMinor).toBe(140);
    expect(pJson.data.trades[1].quantity).toBe(50);
    expect(pJson.data.trades[1].priceMinor).toBe(150);

    // Remaining 50 on s1 must be PARTIALLY_FILLED
    const s1Lookup = await orderByIdGet(
      jsonReq(`http://localhost/api/exchange/orders/${s1.data.order.id}`, 'GET', undefined, tokenA),
      { params: Promise.resolve({ id: s1.data.order.id }) },
    );
    expect(s1Lookup.status).toBe(200);
    expect((await s1Lookup.json()).data.order.status).toBe('PARTIALLY_FILLED');

    // Cross-user cancel MUST be forbidden (403)
    const badCancel = await cancelOrderPost(
      jsonReq(`http://localhost/api/exchange/orders/${s1.data.order.id}/cancel`, 'POST', undefined, tokenB),
      { params: Promise.resolve({ id: s1.data.order.id }) },
    );
    expect(badCancel.status).toBe(403);

    // Owner cancels remaining 50 on s1 -> credits unlocked
    const okCancel = await cancelOrderPost(
      jsonReq(`http://localhost/api/exchange/orders/${s1.data.order.id}/cancel`, 'POST', undefined, tokenA),
      { params: Promise.resolve({ id: s1.data.order.id }) },
    );
    expect(okCancel.status).toBe(200);
    expect((await okCancel.json()).data.order.status).toBe('CANCELLED');

    // Also cancel A's self-buy order
    await cancelOrderPost(
      jsonReq(`http://localhost/api/exchange/orders/${selfBuyJson.data.order.id}/cancel`, 'POST', undefined, tokenA),
      { params: Promise.resolve({ id: selfBuyJson.data.order.id }) },
    );

    const recon = getExchangeStore().reconcileExchange();
    expect(recon.creditsBalanced).toBe(true);
    expect(recon.fundsBalanced).toBe(true);
  });

  it('4. Prevents concurrent double-spending, rejects insufficient funds/credits, and enforces emergency suspension', async () => {
    // Insufficient funds check
    const tooExpensive = await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'BUY', orderType: 'LIMIT', quantity: 5000, limitPriceMinor: 5000, idempotencyKey: 'insuff-funds',
      }, tokenC),
    );
    expect(tooExpensive.status).toBe(422);

    // Concurrent sell orders by A (A currently has 350 OTT available). Two 250 OTT sells -> only ONE may succeed!
    const [r1, r2] = await Promise.all([
      ordersPost(
        jsonReq('http://localhost/api/exchange/orders', 'POST', {
          side: 'SELL', orderType: 'LIMIT', quantity: 250, limitPriceMinor: 200,
          idempotencyKey: `conc-sell-1-${crypto.randomUUID()}`,
        }, tokenA),
      ),
      ordersPost(
        jsonReq('http://localhost/api/exchange/orders', 'POST', {
          side: 'SELL', orderType: 'LIMIT', quantity: 250, limitPriceMinor: 200,
          idempotencyKey: `conc-sell-2-${crypto.randomUUID()}`,
        }, tokenA),
      ),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([201, 422]);

    // Admin secret required for emergency market suspension
    const badAdmin = await marketStatusPost(
      jsonReq('http://localhost/api/exchange/admin/market-status', 'POST', {
        marketId: 'OTT_SANDBOX-INR', status: 'SUSPENDED', reason: 'Unauthorized attempt',
      }),
    );
    expect(badAdmin.status).toBe(403);

    const suspendRes = await marketStatusPost(
      jsonReq(
        'http://localhost/api/exchange/admin/market-status',
        'POST',
        { marketId: 'OTT_SANDBOX-INR', status: 'SUSPENDED', reason: 'Maintenance test' },
        undefined,
        { 'x-ottune-admin-secret': 'test-admin-secret-123' },
      ),
    );
    expect(suspendRes.status).toBe(200);

    const blockedOrder = await ordersPost(
      jsonReq('http://localhost/api/exchange/orders', 'POST', {
        side: 'BUY', orderType: 'LIMIT', quantity: 1, limitPriceMinor: 100, idempotencyKey: 'while-suspended',
      }, tokenC),
    );
    expect(blockedOrder.status).toBe(503);

    // Resume market
    const resumeRes = await marketStatusPost(
      jsonReq(
        'http://localhost/api/exchange/admin/market-status',
        'POST',
        { marketId: 'OTT_SANDBOX-INR', status: 'ACTIVE', reason: 'Done' },
        undefined,
        { 'x-ottune-admin-secret': 'test-admin-secret-123' },
      ),
    );
    expect(resumeRes.status).toBe(200);

    // Trade immutability trigger verification
    const recent = await (await tradesGet(new Request('http://localhost/api/exchange/trades'))).json();
    expect(recent.data.trades.length).toBeGreaterThanOrEqual(3);

    const db = (globalThis as unknown as { __ottuneLedger: OttuneLedgerStore }).__ottuneLedger.getDatabase();
    expect(() => db.exec(`UPDATE exchange_trades SET price_minor = 1`)).toThrow(/immutable/i);
    expect(() => db.exec(`DELETE FROM exchange_trades`)).toThrow(/immutable/i);
  });
});
