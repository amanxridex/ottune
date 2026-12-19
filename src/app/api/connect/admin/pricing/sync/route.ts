import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { ConnectError, getConnectStore } from '@/lib/connect/store';

const syncSchema = z.object({
  providerId: z.string().min(1).default('openrouter'),
  manualImport: z
    .object({
      modelSlug: z.string().min(1),
      displayName: z.string().min(1),
      inputPricePer1mMicroUsd: z.number().int().nonnegative(),
      outputPricePer1mMicroUsd: z.number().int().nonnegative(),
      cachedInputPricePer1mMicroUsd: z.number().int().nonnegative().nullable().optional(),
      reasoningPricePer1mMicroUsd: z.number().int().nonnegative().nullable().optional(),
      sourceUrl: z.string().optional(),
    })
    .optional(),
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

  const parsed = syncSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid sync payload', 400, parsed.error.flatten());
  }

  const connect = getConnectStore();
  try {
    if (parsed.data.manualImport) {
      const imported = connect.importModelPricing({
        providerId: parsed.data.providerId,
        ...parsed.data.manualImport,
        sourceType: 'ADMIN_IMPORT',
      });
      return jsonOk(imported, 201);
    }

    const result = await connect.syncProviderPricing(parsed.data.providerId);
    return jsonOk(result);
  } catch (err) {
    if (err instanceof ConnectError) return jsonError(err.code, err.message, err.status);
    return jsonError('SYNC_FAILED', err instanceof Error ? err.message : 'Pricing sync failed', 500);
  }
}
