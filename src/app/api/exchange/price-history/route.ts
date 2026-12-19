import { jsonOk } from '@/lib/api/http';
import { getExchangeStore } from '@/lib/exchange/store';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const marketId = url.searchParams.get('marketId') || 'OTT_SANDBOX-INR';
  const limitParam = Number(url.searchParams.get('limit') || 100);
  const limit = Number.isFinite(limitParam) ? Math.min(500, Math.max(1, Math.floor(limitParam))) : 100;

  const points = getExchangeStore().listPriceHistory(marketId, limit);
  return jsonOk({ marketId, points });
}
