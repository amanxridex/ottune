import { jsonOk } from '@/lib/api/http';
import { getConnectStore } from '@/lib/connect/store';

export async function GET(req: Request) {
  const url = new URL(req.url);
  const providerId = url.searchParams.get('providerId') || undefined;
  return jsonOk({
    models: getConnectStore().listModels(providerId),
  });
}
