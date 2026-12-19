import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { ConnectError, getConnectStore } from '@/lib/connect/store';
import { checkRateLimit } from '@/lib/rate-limit';

const allocSchema = z.object({
  quoteId: z.string().min(1),
  idempotencyKey: z.string().min(4).max(128).optional(),
});

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  return jsonOk({
    allocations: getConnectStore().listUserAllocations(user.id),
  });
}

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`connect:alloc:${user.id}:${getClientIp(req)}`, 20, 60_000);
  if (!rl.allowed) return jsonError('RATE_LIMITED', 'Too many allocation requests', 429);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = allocSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid allocation payload', 400, parsed.error.flatten());
  }

  const idempotencyKey = req.headers.get('idempotency-key') || parsed.data.idempotencyKey || '';
  if (!idempotencyKey) {
    return jsonError('MISSING_IDEMPOTENCY_KEY', 'Provide Idempotency-Key header or idempotencyKey field', 400);
  }

  try {
    const result = await getConnectStore().executeAllocation({
      userId: user.id,
      quoteId: parsed.data.quoteId,
      idempotencyKey,
    });
    return jsonOk(result, result.deduplicated ? 200 : 201);
  } catch (err) {
    if (err instanceof ConnectError) return jsonError(err.code, err.message, err.status);
    return jsonError('ALLOCATION_FAILED', err instanceof Error ? err.message : 'Allocation failed', 500);
  }
}
