import { jsonOk } from '@/lib/api/http';
import { getExchangeStore } from '@/lib/exchange/store';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const marketId = url.searchParams.get('marketId') || 'OTT_SANDBOX-INR';
  const depthParam = Number(url.searchParams.get('depth') || 20);
  const depth = Number.isFinite(depthParam) ? Math.min(50, Math.max(1, Math.floor(depthParam))) : 20;

  const book = getExchangeStore().getOrderBook(marketId, depth);
  return jsonOk(book);
}
