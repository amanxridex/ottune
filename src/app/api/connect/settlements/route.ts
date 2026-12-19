import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  return jsonOk({
    settlements: getConnectStore().listUserSettlements(user.id),
  });
}
