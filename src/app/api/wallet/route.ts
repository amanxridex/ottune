import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const store = getLedgerStore();
  const wallet = store.getWalletByUserId(user.id);
  if (!wallet) return jsonError('WALLET_NOT_FOUND', 'Wallet not provisioned', 404);

  const sec = store.getSecuritySettings(user.id);
  const reconciliation = store.reconcileWallet(user.id);
  const recent = store.listTransactions({ userId: user.id, page: 1, pageSize: 5 });

  return jsonOk({
    profile: user,
    wallet,
    security: {
      totpEnabled: sec.totpEnabled,
      stepUpThreshold: sec.stepUpThreshold,
      lastStepUpAt: sec.lastStepUpAt,
      suspiciousActivityFlag: sec.suspiciousActivityFlag,
    },
    reconciliation,
    recentTransactions: recent.items,
  });
}
