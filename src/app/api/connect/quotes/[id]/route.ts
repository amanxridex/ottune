import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { ConnectError, getConnectStore } from '@/lib/connect/store';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const { id } = await context.params;
  try {
    const quote = getConnectStore().getQuoteById(user.id, id);
    if (!quote) return jsonError('QUOTE_NOT_FOUND', 'Quote not found', 404);
    return jsonOk({ quote });
  } catch (err) {
    if (err instanceof ConnectError) return jsonError(err.code, err.message, err.status);
    return jsonError('QUOTE_LOOKUP_FAILED', 'Unable to fetch quote', 500);
  }
}
