import { verifyHmacSha256 } from '@/lib/crypto';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function POST(
  req: Request,
  context: { params: Promise<{ provider: string }> },
) {
  const { provider } = await context.params;
  const secret = process.env.OTTUNE_CONNECT_WEBHOOK_SECRET;
  const signature = req.headers.get('x-ottune-signature') || '';
  const rawBody = await req.text();

  if (!secret || !signature || !verifyHmacSha256(rawBody, signature, secret)) {
    return jsonError('INVALID_SIGNATURE', 'Webhook signature verification failed', 401);
  }

  return jsonOk({
    received: true,
    provider,
    note: 'Connect webhook verified. Live external settlement callbacks are enabled only after authorized provider integration.',
  });
}
