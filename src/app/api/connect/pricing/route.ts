import { jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const modelId = url.searchParams.get('modelId') || undefined;
  const connect = getConnectStore();
  return jsonOk({
    snapshots: connect.listPriceSnapshots(modelId),
    fxRate: connect.getLatestFxRate('USD', 'INR'),
    denomination: connect.getDenomination(),
  });
}
