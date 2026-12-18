import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

const VerifySchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'Verification code must be 6 digits'),
});

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = VerifySchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Enter a valid 6-digit verification code', 400);
  }

  try {
    const profile = getLedgerStore().verifyEmail(user.id, parsed.data.code);
    return jsonOk({ profile });
  } catch (err) {
    return jsonError('VERIFICATION_FAILED', err instanceof Error ? err.message : 'Verification failed', 400);
  }
}

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const isSandbox = process.env.NODE_ENV !== 'production' || process.env.OTTUNE_SANDBOX_MODE !== 'false';
  const code = isSandbox ? getLedgerStore().getVerificationCodeForSandbox(user.id) : null;
  return jsonOk({
    emailVerified: user.emailVerified,
    ...(code ? { sandboxVerificationCode: code } : {}),
  });
}
