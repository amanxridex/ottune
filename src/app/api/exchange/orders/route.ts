import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { ExchangeError, getExchangeStore } from '@/lib/exchange/store';
import { checkRateLimit } from '@/lib/rate-limit';

const placeOrderSchema = z.object({
  marketId: z.string().min(1).default('OTT_SANDBOX-INR'),
  side: z.enum(['BUY', 'SELL']),
  orderType: z.enum(['LIMIT', 'MARKET']),
  quantity: z.number().int().positive(),
  limitPriceMinor: z.number().int().positive().nullable().optional(),
  maxSlippageBps: z.number().int().min(0).max(5000).optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
});

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const url = new URL(req.url);
  const marketId = url.searchParams.get('marketId') || undefined;
  const status = url.searchParams.get('status') || undefined;

  const exchange = getExchangeStore();
  return jsonOk({
    orders: exchange.listUserOrders(user.id, marketId, status),
    balances: exchange.getUserBalances(user.id),
  });
}

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`ex:order:${user.id}:${getClientIp(req)}`, 30, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many order requests. Please slow down.', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON request body', 400);
  }

  const parsed = placeOrderSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid order parameters', 400, parsed.error.flatten());
  }

  const idempotencyKey =
    req.headers.get('idempotency-key') || parsed.data.idempotencyKey || '';
  if (!idempotencyKey) {
    return jsonError(
      'MISSING_IDEMPOTENCY_KEY',
      'Provide Idempotency-Key header or idempotencyKey field',
      400,
    );
  }

  try {
    const result = getExchangeStore().placeOrder({
      userId: user.id,
      marketId: parsed.data.marketId,
      side: parsed.data.side,
      orderType: parsed.data.orderType,
      quantity: parsed.data.quantity,
      limitPriceMinor: parsed.data.limitPriceMinor ?? null,
      maxSlippageBps: parsed.data.maxSlippageBps,
      idempotencyKey,
    });
    return jsonOk(result, result.deduplicated ? 200 : 201);
  } catch (err) {
    if (err instanceof ExchangeError) {
      return jsonError(err.code, err.message, err.status);
    }
    return jsonError(
      'ORDER_FAILED',
      err instanceof Error ? err.message : 'Unable to place order',
      500,
    );
  }
}
