import { jsonError, jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET(req: Request) {
  const configured = process.env.OTTUNE_ADMIN_SECRET;
  const provided = req.headers.get('x-ottune-admin-secret');
  if (!configured || !provided || provided !== configured) {
    return jsonError('FORBIDDEN', 'Valid admin authorization required', 403);
  }

  const connect = getConnectStore();
  return jsonOk({
    reserves: connect.listReserves(),
    denomination: connect.getDenomination(),
  });
}
