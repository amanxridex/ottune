import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getPayStore, PayError } from '@/lib/pay/store';

const createKeySchema = z.object({
  label: z.string().min(1).max(80).default('Sandbox Secret Key'),
  scopes: z.array(z.string()).optional(),
});

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);
  try {
    const body = await req.json();
    const parsed = createKeySchema.safeParse(body);
    if (!parsed.success) return jsonError('VALIDATION_ERROR', 'Invalid key request', 400);
    const created = getPayStore().createApiKey(user.id, parsed.data.label, parsed.data.scopes);
    return jsonOk(created, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('KEY_CREATE_FAILED', 'Unable to create API key', 500);
  }
}

export async function DELETE(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);
  const url = new URL(req.url);
  const id = url.searchParams.get('id') || '';
  if (!id) return jsonError('MISSING_ID', 'Key id required', 400);
  try {
    getPayStore().revokeApiKey(user.id, id);
    return jsonOk({ revoked: true, id });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('KEY_REVOKE_FAILED', 'Unable to revoke API key', 500);
  }
}
