import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { ExchangeError, getExchangeStore } from '@/lib/exchange/store';
import { checkRateLimit } from '@/lib/rate-limit';

const depositSchema = z.object({
  amountMinor: z.number().int().positive().max(100_000_000),
});

export async function POST(req: Request) {
  if (process.env.OTTUNE_SANDBOX_MODE === 'false') {
    return jsonError('SANDBOX_DISABLED', 'Sandbox deposits are disabled in production mode', 403);
  }

  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`ex:deposit:${user.id}:${getClientIp(req)}`, 10, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many sandbox deposit requests', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = depositSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid deposit amount', 400, parsed.error.flatten());
  }

  try {
    const balances = getExchangeStore().depositSandboxFunds(user.id, parsed.data.amountMinor);
    return jsonOk({ balances }, 201);
  } catch (err) {
    if (err instanceof ExchangeError) {
      return jsonError(err.code, err.message, err.status);
    }
    return jsonError('DEPOSIT_FAILED', 'Unable to deposit sandbox funds', 500);
  }
}
