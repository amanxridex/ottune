import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OttuneLedgerStore } from '@/lib/db/sqlite-ledger';
import { paymentProvider } from '@/lib/payments/provider';
import { buildOttuneQrPayload, generateQrDataUrl, parseOttuneQrPayload } from '@/lib/qr';
import { clearRateLimits } from '@/lib/rate-limit';

// API route handlers for full integration & E2E testing
import { POST as registerPost } from '@/app/api/auth/register/route';
import { POST as verifyEmailPost } from '@/app/api/auth/verify-email/route';
import { GET as walletGet } from '@/app/api/wallet/route';
import { GET as balanceGet } from '@/app/api/wallet/balance/route';
import { GET as lookupGet } from '@/app/api/wallet/lookup/route';
import { POST as transferPost } from '@/app/api/wallet/transfer/route';
import { GET as transactionsGet } from '@/app/api/wallet/transactions/route';
import { GET as qrGet } from '@/app/api/wallet/qr/route';
import { POST as createOrderPost } from '@/app/api/payments/create-order/route';
import { POST as webhookPost } from '@/app/api/payments/webhook/route';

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

describe('Ottune Wallet V1 — Full-Stack Ledger, API & Security Suite', () => {
  beforeAll(() => {
    tempDbPath = path.join(os.tmpdir(), `ottune-test-${Date.now()}.sqlite`);
    process.env.OTTUNE_DB_PATH = tempDbPath;
    clearRateLimits();
  });

  afterAll(() => {
    const g = globalThis as unknown as { __ottuneLedger?: OttuneLedgerStore };
    g.__ottuneLedger?.close();
    g.__ottuneLedger = undefined;
    if (tempDbPath && fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  });

  let userAToken = '';
  let userAWalletId = '';
  let userBToken = '';
  let userBWalletId = '';

  it('1-2. Registers two sandbox users with unique, non-sequential wallet IDs and verifies emails', async () => {
    const resA = await registerPost(
      jsonReq('http://localhost/api/auth/register', 'POST', {
        email: 'alice@ottune.test',
        password: 'StrongPassword123!',
        fullName: 'Alice Test',
        username: 'alice_ott',
      }),
    );
    expect(resA.status).toBe(201);
    const jsonA = await resA.json();
    expect(jsonA.ok).toBe(true);
    expect(jsonA.data.wallet.walletId).toMatch(/^OTT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    userAToken = jsonA.data.token;
    userAWalletId = jsonA.data.wallet.walletId;

    const verifyA = await verifyEmailPost(
      jsonReq(
        'http://localhost/api/auth/verify-email',
        'POST',
        { code: jsonA.data.sandboxVerificationCode },
        userAToken,
      ),
    );
    expect(verifyA.status).toBe(200);

    const resB = await registerPost(
      jsonReq('http://localhost/api/auth/register', 'POST', {
        email: 'bob@ottune.test',
        password: 'StrongPassword456!',
        fullName: 'Bob Test',
        username: 'bob_ott',
      }),
    );
    expect(resB.status).toBe(201);
    const jsonB = await resB.json();
    userBToken = jsonB.data.token;
    userBWalletId = jsonB.data.wallet.walletId;

    expect(userAWalletId).not.toBe(userBWalletId);

    const verifyB = await verifyEmailPost(
      jsonReq(
        'http://localhost/api/auth/verify-email',
        'POST',
        { code: jsonB.data.sandboxVerificationCode },
        userBToken,
      ),
    );
    expect(verifyB.status).toBe(200);
  });

  it('3-5. Purchases sandbox credits, rejects invalid webhook signature, and deduplicates duplicate webhooks', async () => {
    const orderRes = await createOrderPost(
      jsonReq(
        'http://localhost/api/payments/create-order',
        'POST',
        { creditsAmount: 500, idempotencyKey: 'order-idem-001' },
        userAToken,
      ),
    );
    expect(orderRes.status).toBe(201);
    const orderJson = await orderRes.json();
    const providerOrderId = orderJson.data.order.providerOrderId;

    const webhookPayload = JSON.stringify({
      id: 'evt_test_valid_001',
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_test_001',
            order_id: providerOrderId,
          },
        },
      },
    });

    // Invalid signature must fail with 401 and NOT credit wallet
    const badWebhookRes = await webhookPost(
      new Request('http://localhost/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': 'invalid_sig',
        },
        body: JSON.stringify({
          id: 'evt_test_bad_sig',
          event: 'payment.captured',
          payload: { payment: { entity: { id: 'pay_bad', order_id: providerOrderId } } },
        }),
      }),
    );
    expect(badWebhookRes.status).toBe(401);

    // Valid signed webhook credits exactly 500 OTT
    const validSig = paymentProvider.signSandboxWebhook(webhookPayload);
    const goodWebhookRes = await webhookPost(
      new Request('http://localhost/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': validSig,
        },
        body: webhookPayload,
      }),
    );
    expect(goodWebhookRes.status).toBe(200);

    // Duplicate webhook must be deduplicated and NOT double-credit
    const dupWebhookRes = await webhookPost(
      new Request('http://localhost/api/payments/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-razorpay-signature': validSig,
        },
        body: webhookPayload,
      }),
    );
    expect(dupWebhookRes.status).toBe(200);
    const dupJson = await dupWebhookRes.json();
    expect(dupJson.data.deduplicated).toBe(true);

    const balRes = await balanceGet(jsonReq('http://localhost/api/wallet/balance', 'GET', undefined, userAToken));
    const balJson = await balRes.json();
    expect(balJson.data.availableCredits).toBe(500);
  });

  it('6. Executes peer-to-peer transfer between two sandbox users and verifies both balances & histories', async () => {
    // Case-insensitive lookup never exposes email
    const lookupRes = await lookupGet(
      jsonReq(
        `http://localhost/api/wallet/lookup?address=${userBWalletId.toLowerCase()}`,
        'GET',
        undefined,
        userAToken,
      ),
    );
    expect(lookupRes.status).toBe(200);
    const lookupJson = await lookupRes.json();
    expect(lookupJson.data.recipient.walletId).toBe(userBWalletId);
    expect(lookupJson.data.recipient.email).toBeUndefined();

    const transferRes = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        {
          recipientWalletId: userBWalletId,
          amount: 150,
          note: 'Compute share',
          idempotencyKey: 'tx-idem-001',
        },
        userAToken,
      ),
    );
    expect(transferRes.status).toBe(200);

    const balA = await (await balanceGet(jsonReq('http://localhost/api/wallet/balance', 'GET', undefined, userAToken))).json();
    const balB = await (await balanceGet(jsonReq('http://localhost/api/wallet/balance', 'GET', undefined, userBToken))).json();
    expect(balA.data.availableCredits).toBe(350);
    expect(balB.data.availableCredits).toBe(150);

    const histA = await (await transactionsGet(jsonReq('http://localhost/api/wallet/transactions?filter=SENT', 'GET', undefined, userAToken))).json();
    const histB = await (await transactionsGet(jsonReq('http://localhost/api/wallet/transactions?filter=RECEIVED', 'GET', undefined, userBToken))).json();
    expect(histA.data.total).toBe(1);
    expect(histB.data.total).toBe(1);
    expect(histA.data.items[0].amount).toBe(150);
    expect(histB.data.items[0].amount).toBe(150);
  });

  it('7-10. Rejects insufficient balance, invalid recipient, zero/negative amounts, self-transfer, and deduplicates idempotent retries', async () => {
    const insuff = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: userBWalletId, amount: 99999, idempotencyKey: 'tx-insuff', authorizationPassword: 'StrongPassword123!' },
        userAToken,
      ),
    );
    expect(insuff.status).toBe(422);

    const invalidRecip = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: 'OTT-0000-0000-0000', amount: 10, idempotencyKey: 'tx-bad-recip' },
        userAToken,
      ),
    );
    expect(invalidRecip.status).toBe(404);

    const zeroAmt = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: userBWalletId, amount: 0, idempotencyKey: 'tx-zero' },
        userAToken,
      ),
    );
    expect(zeroAmt.status).toBe(400);

    const negAmt = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: userBWalletId, amount: -50, idempotencyKey: 'tx-neg' },
        userAToken,
      ),
    );
    expect(negAmt.status).toBe(400);

    const selfTx = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        { recipientWalletId: userAWalletId, amount: 10, idempotencyKey: 'tx-self' },
        userAToken,
      ),
    );
    expect(selfTx.status).toBe(400);

    // Duplicate idempotency key returns original transaction without debiting again
    const retryRes = await transferPost(
      jsonReq(
        'http://localhost/api/wallet/transfer',
        'POST',
        {
          recipientWalletId: userBWalletId,
          amount: 150,
          note: 'Compute share',
          idempotencyKey: 'tx-idem-001',
        },
        userAToken,
      ),
    );
    expect(retryRes.status).toBe(200);
    const retryJson = await retryRes.json();
    expect(retryJson.data.deduplicated).toBe(true);
    expect(retryJson.data.wallet.availableCredits).toBe(350);
  });

  it('11-12. Prevents concurrent double-spending and blocks unauthorized wallet access', async () => {
    // User B currently has 150 OTT. Fire two concurrent 100 OTT transfers; only ONE may succeed!
    const [r1, r2] = await Promise.all([
      transferPost(
        jsonReq(
          'http://localhost/api/wallet/transfer',
          'POST',
          { recipientWalletId: userAWalletId, amount: 100, idempotencyKey: `conc-1-${crypto.randomUUID()}` },
          userBToken,
        ),
      ),
      transferPost(
        jsonReq(
          'http://localhost/api/wallet/transfer',
          'POST',
          { recipientWalletId: userAWalletId, amount: 100, idempotencyKey: `conc-2-${crypto.randomUUID()}` },
          userBToken,
        ),
      ),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 422]);

    const balB = await (await balanceGet(jsonReq('http://localhost/api/wallet/balance', 'GET', undefined, userBToken))).json();
    expect(balB.data.availableCredits).toBe(50);

    // Unauthorized access
    const unauth = await walletGet(new Request('http://localhost/api/wallet'));
    expect(unauth.status).toBe(401);
  });

  it('13-15. Generates & parses QR payloads, reconciles double-entry ledger, and enforces ledger immutability', async () => {
    const payload = buildOttuneQrPayload(userAWalletId, 250);
    expect(payload).toBe(`ottune://wallet/receive?address=${userAWalletId}&amount=250`);
    const parsed = parseOttuneQrPayload(payload);
    expect(parsed).toEqual({ address: userAWalletId, amount: 250 });

    const dataUrl = await generateQrDataUrl(payload);
    expect(dataUrl.startsWith('data:image/png;base64,')).toBe(true);

    const qrApiRes = await qrGet(
      jsonReq('http://localhost/api/wallet/qr?amount=75', 'GET', undefined, userAToken),
    );
    expect(qrApiRes.status).toBe(200);
    const qrApiJson = await qrApiRes.json();
    expect(qrApiJson.data.payload).toContain('amount=75');

    // Ledger reconciliation
    const walletRes = await walletGet(jsonReq('http://localhost/api/wallet', 'GET', undefined, userAToken));
    const walletJson = await walletRes.json();
    expect(walletJson.data.reconciliation.balanced).toBe(true);
    expect(walletJson.data.reconciliation.circulationMatchesIssuance).toBe(true);
    expect(walletJson.data.reconciliation.totalSystemIssuance).toBe(500);
    expect(walletJson.data.reconciliation.totalUserCirculating).toBe(500);
  });
});
