import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { ExchangeError, getExchangeStore } from '@/lib/exchange/store';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const { id } = await context.params;
  try {
    const data = getExchangeStore().getOrderById(user.id, id);
    return jsonOk(data);
  } catch (err) {
    if (err instanceof ExchangeError) {
      return jsonError(err.code, err.message, err.status);
    }
    return jsonError('ORDER_LOOKUP_FAILED', 'Unable to fetch order', 500);
  }
}
