import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { checkRateLimit } from '@/lib/rate-limit';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`lookup:${user.id}:${getClientIp(req)}`, 60, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many lookup requests', 429);
  }

  const url = new URL(req.url);
  const address = url.searchParams.get('address')?.trim() || '';
  if (!/^OTT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(address)) {
    return jsonError('INVALID_WALLET_ID', 'Wallet ID must match OTT-XXXX-XXXX-XXXX', 400);
  }

  const recipient = getLedgerStore().lookupPublicWallet(address);
  if (!recipient) {
    return jsonError('RECIPIENT_NOT_FOUND', 'No Ottune wallet found for this ID', 404);
  }

  return jsonOk({ recipient });
}
