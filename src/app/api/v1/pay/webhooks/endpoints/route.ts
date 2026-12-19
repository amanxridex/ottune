import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

const webhookSchema = z.object({
  url: z.string().url(),
  events: z.array(z.string()).optional(),
});

export async function GET(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'webhooks:manage');
    const pay = getPayStore();
    return jsonOk({
      endpoints: pay.listMerchantWebhookEndpoints(merchant.id),
      deliveries: pay.listMerchantWebhookDeliveries(merchant.id),
    });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('FETCH_FAILED', 'Unable to fetch webhooks', 500);
  }
}

export async function POST(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'webhooks:manage');
    const body = await req.json();
    const parsed = webhookSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError('VALIDATION_ERROR', 'Invalid webhook endpoint', 400, parsed.error.flatten());
    }
    const created = getPayStore().registerWebhookEndpoint({
      merchantId: merchant.id,
      url: parsed.data.url,
      events: parsed.data.events,
    });
    return jsonOk(created, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('WEBHOOK_CREATE_FAILED', 'Unable to create webhook endpoint', 500);
  }
}
