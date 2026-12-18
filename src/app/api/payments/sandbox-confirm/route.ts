import crypto from 'node:crypto';
import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { paymentProvider } from '@/lib/payments/provider';
import { jsonError, jsonOk } from '@/lib/api/http';

const SandboxConfirmSchema = z.object({
  orderReference: z.string().min(1),
  outcome: z.enum(['paid', 'failed']).default('paid'),
});

/**
 * Sandbox-only test checkout completion endpoint.
 * Never trusts client balances or status; generates a provider-signed webhook payload
 * and runs the exact same HMAC-SHA256 verification and idempotent ledger credit path.
 */
export async function POST(req: Request) {
  if (process.env.NODE_ENV === 'production' && process.env.OTTUNE_SANDBOX_MODE !== 'true') {
    return jsonError('SANDBOX_DISABLED', 'Sandbox confirmation is disabled in production', 403);
  }

  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = SandboxConfirmSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid sandbox confirmation request', 400);
  }

  const store = getLedgerStore();
  const order = store.getPaymentOrderByReference(parsed.data.orderReference, user.id);
  if (!order) return jsonError('ORDER_NOT_FOUND', 'Payment order not found', 404);

  const providerPaymentId = `pay_test_${crypto.randomBytes(6).toString('hex')}`;
  const providerEventId = `evt_test_${crypto.randomBytes(6).toString('hex')}`;
  const eventType = parsed.data.outcome === 'paid' ? 'payment.captured' : 'payment.failed';

  const webhookBody = JSON.stringify({
    id: providerEventId,
    event: eventType,
    payload: {
      payment: {
        entity: {
          id: providerPaymentId,
          order_id: order.providerOrderId,
          amount: order.totalMinor,
          currency: order.currency,
        },
      },
    },
  });

  const webhookSig = paymentProvider.signSandboxWebhook(webhookBody);
  const signatureValid = paymentProvider.verifyWebhookSignature(webhookBody, webhookSig);

  const result = store.recordPaymentEventAndCredit({
    providerOrderId: order.providerOrderId,
    providerPaymentId,
    providerEventId,
    eventType,
    signatureValid,
    payload: JSON.parse(webhookBody),
  });

  const wallet = store.getWalletByUserId(user.id);

  return jsonOk({
    order: result.order,
    transaction: result.transaction,
    wallet,
    deduplicated: result.deduplicated,
  });
}
