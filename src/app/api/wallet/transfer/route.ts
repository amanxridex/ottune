import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { verifyTotpCode } from '@/lib/crypto';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { getClientIp, jsonError, jsonOk } from '@/lib/api/http';
import { checkRateLimit } from '@/lib/rate-limit';

const TransferSchema = z.object({
  recipientWalletId: z
    .string()
    .trim()
    .regex(/^OTT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i, 'Invalid recipient wallet ID'),
  amount: z.number().int().positive('Amount must be a positive integer'),
  note: z.string().max(240).optional(),
  idempotencyKey: z.string().min(8).max(128).optional(),
  authorizationPassword: z.string().optional(),
  totpCode: z.string().optional(),
});

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const rl = checkRateLimit(`transfer:${user.id}:${getClientIp(req)}`, 30, 60_000);
  if (!rl.allowed) {
    return jsonError('RATE_LIMITED', 'Too many transfer attempts. Please wait.', 429);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Request body must be valid JSON', 400);
  }

  const parsed = TransferSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid transfer payload', 400, parsed.error.flatten());
  }

  const headerIdem = req.headers.get('idempotency-key')?.trim();
  const idempotencyKey = headerIdem || parsed.data.idempotencyKey;
  if (!idempotencyKey) {
    return jsonError('IDEMPOTENCY_REQUIRED', 'Idempotency key is required for transfers', 400);
  }

  const store = getLedgerStore();
  const sec = store.getSecuritySettings(user.id);

  // Step-up authorization check for transfers >= threshold (or if TOTP is enabled)
  if (parsed.data.amount >= sec.stepUpThreshold || sec.totpEnabled) {
    if (sec.totpEnabled && sec.totpSecret) {
      if (!parsed.data.totpCode || !verifyTotpCode(sec.totpSecret, parsed.data.totpCode)) {
        return jsonError('STEP_UP_REQUIRED', 'Valid 2FA code required to authorize this transfer', 403);
      }
    } else if (parsed.data.authorizationPassword) {
      try {
        store.authenticateUser(user.email, parsed.data.authorizationPassword);
      } catch {
        return jsonError('STEP_UP_FAILED', 'Invalid authorization password', 403);
      }
    } else {
      const recentStepUp =
        sec.lastStepUpAt && Date.now() - new Date(sec.lastStepUpAt).getTime() < 5 * 60 * 1000;
      if (!recentStepUp) {
        return jsonError(
          'STEP_UP_REQUIRED',
          'Password authorization required for transfers at or above your security threshold',
          403,
        );
      }
    }
  }

  try {
    const result = store.executeTransfer({
      senderUserId: user.id,
      recipientWalletId: parsed.data.recipientWalletId,
      amount: parsed.data.amount,
      note: parsed.data.note,
      idempotencyKey,
    });
    const wallet = store.getWalletByUserId(user.id);
    return jsonOk({
      transaction: result.transaction,
      wallet,
      deduplicated: result.deduplicated,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Transfer failed';
    const status = msg.includes('Insufficient')
      ? 422
      : msg.includes('not found')
        ? 404
        : msg.includes('reused')
          ? 409
          : 400;
    return jsonError('TRANSFER_FAILED', msg, status);
  }
}
