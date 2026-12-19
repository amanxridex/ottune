import { jsonError, jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const connect = getConnectStore();
  const provider = connect.getProviderById(id);
  if (!provider) {
    return jsonError('PROVIDER_NOT_FOUND', `Provider ${id} not found`, 404);
  }
  return jsonOk({
    provider,
    models: connect.listModels(id),
  });
}
