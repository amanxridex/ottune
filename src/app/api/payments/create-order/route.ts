import { z } from 'zod';
import crypto from 'node:crypto';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { calculatePurchaseQuote, PURCHASE_LIMITS } from '@/lib/pricing';
import { paymentProvider } from '@/lib/payments/provider';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { checkRateLimit } from '@/lib/rate-limit';

const CreateOrderSchema = z.object({
  creditsAmount: z.number().int().min(PURCHASE_LIMITS.minCredits).max(PURCHASE_LIMITS.maxCredits),
  idempotencyKey: z.string().min(8).max(128).optional(),
});

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`create-order:${user.id}:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many payment order requests', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Request body must be valid JSON', 400);
  }

  const parsed = CreateOrderSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError(
      'VALIDATION_ERROR',
      `Credits amount must be an integer between ${PURCHASE_LIMITS.minCredits} and ${PURCHASE_LIMITS.maxCredits}`,
      400,
      parsed.error.flatten(),
    );
  }

  const headerIdem = req.headers.get('idempotency-key')?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey || crypto.randomUUID();

  try {
    const quote = calculatePurchaseQuote(parsed.data.creditsAmount);
    const store = getLedgerStore();
    const wallet = store.getWalletByUserId(user.id);
    if (!wallet) return jsonError('WALLET_NOT_FOUND', 'Wallet not found', 404);

    const providerOrder = await paymentProvider.createOrder({
      orderReference: `OTT-${Date.now().toString(36).toUpperCase()}`,
      amountMinor: quote.totalMinor,
      currency: quote.currency,
      notes: { walletId: wallet.walletId, credits: String(quote.creditsAmount) },
    });

    const order = store.createPaymentOrder({
      userId: user.id,
      creditsAmount: quote.creditsAmount,
      subtotalMinor: quote.subtotalMinor,
      feeMinor: quote.feeMinor,
      totalMinor: quote.totalMinor,
      currency: quote.currency,
      providerOrderId: providerOrder.providerOrderId,
      idempotencyKey,
    });

    return jsonOk(
      {
        order,
        quote,
        checkout: {
          provider: providerOrder.provider,
          mode: providerOrder.mode,
          keyId: providerOrder.keyId,
          providerOrderId: providerOrder.providerOrderId,
          amountMinor: providerOrder.amountMinor,
          currency: providerOrder.currency,
        },
      },
      201,
    );
  } catch (err) {
    return jsonError(
      'ORDER_CREATE_FAILED',
      err instanceof Error ? err.message : 'Unable to create payment order',
      400,
    );
  }
}
