import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const url = new URL(req.url);
  const orderReference = url.searchParams.get('orderReference')?.trim();
  const providerOrderId = url.searchParams.get('providerOrderId')?.trim();

  const store = getLedgerStore();
  let order = orderReference
    ? store.getPaymentOrderByReference(orderReference, user.id)
    : providerOrderId
      ? store.getPaymentOrderByProviderOrderId(providerOrderId)
      : null;

  if (order && order.userId !== user.id) {
    return jsonError('FORBIDDEN', 'You do not have access to this payment order', 403);
  }

  if (!order) {
    return jsonError('ORDER_NOT_FOUND', 'Payment order not found', 404);
  }

  const transaction = order.transactionId
    ? store.getTransactionByIdForUser(order.transactionId, user.id)
    : null;
  const wallet = store.getWalletByUserId(user.id);

  return jsonOk({ order, transaction, wallet });
}
