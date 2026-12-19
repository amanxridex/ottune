import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getExchangeStore } from '@/lib/exchange/store';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const marketId = url.searchParams.get('marketId') || 'OTT_SANDBOX-INR';
  const scope = url.searchParams.get('scope') || 'market';
  const limitParam = Number(url.searchParams.get('limit') || 50);
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.floor(limitParam))) : 50;

  const exchange = getExchangeStore();

  if (scope === 'mine') {
    const user = await getAuthenticatedUser(req);
    if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);
    return jsonOk({ trades: exchange.listUserTrades(user.id, limit) });
  }

  return jsonOk({ trades: exchange.listRecentTrades(marketId, limit) });
}
