import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { ExchangeError, getExchangeStore } from '@/lib/exchange/store';

const marketStatusSchema = z.object({
  marketId: z.string().min(1).default('OTT_SANDBOX-INR'),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'CLOSED']),
  reason: z.string().max(300).optional(),
});

export async function POST(req: Request) {
  const configuredSecret = process.env.OTTUNE_ADMIN_SECRET;
  const providedSecret = req.headers.get('x-ottune-admin-secret');
  if (!configuredSecret || !providedSecret || providedSecret !== configuredSecret) {
    return jsonError('FORBIDDEN', 'Valid admin authorization required', 403);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = marketStatusSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid market status payload', 400, parsed.error.flatten());
  }

  try {
    const market = getExchangeStore().setMarketStatus({
      marketId: parsed.data.marketId,
      status: parsed.data.status,
      reason: parsed.data.reason,
    });
    return jsonOk({ market });
  } catch (err) {
    if (err instanceof ExchangeError) {
      return jsonError(err.code, err.message, err.status);
    }
    return jsonError('MARKET_UPDATE_FAILED', 'Unable to update market status', 500);
  }
}
