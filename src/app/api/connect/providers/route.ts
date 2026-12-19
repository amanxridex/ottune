import { jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET() {
  const connect = getConnectStore();
  return jsonOk({
    providers: connect.listProviders(),
    denomination: connect.getDenomination(),
    disclaimer:
      'Ottune Connect is NOT an AI inference aggregator. Providers marked UNAVAILABLE await authorized commercial settlement agreements. Direct external account credit deposits are not currently supported.',
  });
}
