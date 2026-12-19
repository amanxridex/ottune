import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

const reconSchema = z.object({
  environment: z.enum(['SANDBOX', 'LIVE']).default('SANDBOX'),
});

export async function POST(req: Request) {
  const configured = process.env.OTTUNE_ADMIN_SECRET;
  const provided = req.headers.get('x-ottune-admin-secret');
  if (!configured || !provided || provided !== configured) {
    return jsonError('FORBIDDEN', 'Valid admin authorization required', 403);
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const parsed = reconSchema.safeParse(body);
  const env = parsed.success ? parsed.data.environment : 'SANDBOX';

  const report = getConnectStore().runReconciliation(env);
  return jsonOk({ report });
}
