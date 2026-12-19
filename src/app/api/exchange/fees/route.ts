import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getExchangeStore } from '@/lib/exchange/store';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const url = new URL(req.url);
  const limitParam = Number(url.searchParams.get('limit') || 50);
  const limit = Number.isFinite(limitParam) ? Math.min(200, Math.max(1, Math.floor(limitParam))) : 50;

  return jsonOk(getExchangeStore().listUserFees(user.id, limit));
}
