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
    const settlement = getConnectStore().getSettlementById(user.id, id);
    if (!settlement) return jsonError('SETTLEMENT_NOT_FOUND', 'Settlement not found', 404);
    return jsonOk({ settlement });
  } catch (err) {
    if (err instanceof ConnectError) return jsonError(err.code, err.message, err.status);
    return jsonError('SETTLEMENT_LOOKUP_FAILED', 'Unable to fetch settlement', 500);
  }
}
