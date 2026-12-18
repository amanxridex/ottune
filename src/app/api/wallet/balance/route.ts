import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const wallet = getLedgerStore().getWalletByUserId(user.id);
  if (!wallet) return jsonError('WALLET_NOT_FOUND', 'Wallet not found', 404);

  return jsonOk({
    walletId: wallet.walletId,
    availableCredits: wallet.availableCredits,
    pendingCredits: wallet.pendingCredits,
    status: wallet.status,
    updatedAt: wallet.updatedAt,
  });
}
