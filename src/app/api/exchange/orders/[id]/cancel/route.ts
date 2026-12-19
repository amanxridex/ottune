import { getAuthenticatedUser } from '@/lib/auth/session';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { ExchangeError, getExchangeStore } from '@/lib/exchange/store';
import { checkRateLimit } from '@/lib/rate-limit';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`ex:cancel:${user.id}:${getClientIp(req)}`, 30, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many cancellation requests', 429);
  }

  const { id } = await context.params;
  try {
    const data = getExchangeStore().cancelOrder(user.id, id);
    return jsonOk(data);
  } catch (err) {
    if (err instanceof ExchangeError) {
      return jsonError(err.code, err.message, err.status);
    }
    return jsonError('CANCEL_FAILED', 'Unable to cancel order', 500);
  }
}
