import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { jsonError, jsonOk } from '@/lib/api/http';

const UpdateProfileSchema = z.object({
  fullName: z.string().max(80).optional(),
  username: z.string().regex(/^[a-zA-Z0-9_]{3,24}$/).nullable().optional().or(z.literal('')),
});

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);
  return jsonOk({ profile: user });
}

export async function PATCH(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }

  const parsed = UpdateProfileSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid profile fields', 400, parsed.error.flatten());
  }

  try {
    const profile = getLedgerStore().updateProfile(user.id, {
      fullName: parsed.data.fullName,
      username: parsed.data.username === '' ? null : parsed.data.username,
    });
    return jsonOk({ profile });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Update failed';
    return jsonError('PROFILE_UPDATE_FAILED', msg, msg.includes('reserved') ? 409 : 400);
  }
}
