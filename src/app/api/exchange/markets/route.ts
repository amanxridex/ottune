import { jsonOk } from '@/lib/api/http';
import { getExchangeStore } from '@/lib/exchange/store';

export async function GET() {
  const exchange = getExchangeStore();
  return jsonOk({
    markets: exchange.listMarkets(),
    assets: exchange.listAssets(),
    pricingNotice:
      'OTT credits are standardized internal accounting units. They do not represent a fixed universal ratio of raw OpenAI, Gemini, or Claude tokens. Provider-specific redemption pricing will be handled by Ottune Connect.',
    sandboxMode: process.env.OTTUNE_SANDBOX_MODE !== 'false',
  });
}
