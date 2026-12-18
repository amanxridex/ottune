import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const { id } = await context.params;
  const tx = getLedgerStore().getTransactionByIdForUser(id, user.id);
  if (!tx) {
    return jsonError('TRANSACTION_NOT_FOUND', 'Transaction not found', 404);
  }

  return jsonOk({ transaction: tx });
}
