import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { ConnectError, getConnectStore } from '@/lib/connect/store';
import { checkRateLimit } from '@/lib/rate-limit';

const quoteSchema = z.object({
  providerId: z.string().min(1),
  modelId: z.string().min(1),
  creditsAmount: z.number().int().positive(),
  redemptionMethod: z.string().min(1).default('SANDBOX_ALLOCATION'),
  usageType: z.enum(['STANDARD', 'CACHED_HEAVY', 'REASONING', 'BATCH']).default('STANDARD'),
});

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`connect:quote:${user.id}:${getClientIp(req)}`, 40, 60_000);
  if (!rl.allowed) return jsonError('RATE_LIMITED', 'Too many quote requests', 429);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = quoteSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid quote parameters', 400, parsed.error.flatten());
  }

  try {
    const quote = getConnectStore().createQuote({
      userId: user.id,
      ...parsed.data,
    });
    return jsonOk({ quote }, 201);
  } catch (err) {
    if (err instanceof ConnectError) return jsonError(err.code, err.message, err.status);
    return jsonError('QUOTE_FAILED', err instanceof Error ? err.message : 'Unable to generate quote', 500);
  }
}
