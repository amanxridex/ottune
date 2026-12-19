import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { getPayStore, PayError } from '@/lib/pay/store';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const intent = getPayStore().getPaymentIntentById(id);
  if (!intent) return jsonError('PAYMENT_NOT_FOUND', 'Payment not found', 404);

  const user = await getAuthenticatedUser(req);
  const wallet = user ? getLedgerStore().getWalletByUserId(user.id) : null;

  return jsonOk({
    payment: {
      id: intent.id,
      paymentReference: intent.paymentReference,
      merchantDisplayName: intent.merchantDisplayName,
      merchantLogoUrl: intent.merchantLogoUrl,
      amountCredits: intent.amountCredits,
      feeCredits: intent.feeCredits,
      merchantNetCredits: intent.merchantNetCredits,
      description: intent.description,
      status: intent.status,
      expiresAt: intent.expiresAt,
      successUrl: intent.successUrl,
      cancelUrl: intent.cancelUrl,
      environment: intent.environment,
    },
    customerBalanceCredits: wallet?.availableCredits ?? null,
    authenticated: Boolean(user),
  });
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Sign in with your Ottune Wallet to authorize payment', 401);

  const { id } = await context.params;
  try {
    const intent = getPayStore().authorizePaymentIntent(user.id, id);
    return jsonOk({ payment: intent });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('AUTH_FAILED', 'Unable to authorize payment', 500);
  }
}
