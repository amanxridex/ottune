import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

const createIntentSchema = z.object({
  amountCredits: z.number().int().positive(),
  description: z.string().max(300).optional(),
  merchantReference: z.string().max(120).optional(),
  successUrl: z.string().optional(),
  cancelUrl: z.string().optional(),
  expiresInSeconds: z.number().int().min(60).max(86400).optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
});

export async function POST(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:write');
    const body = await req.json();
    const parsed = createIntentSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError('VALIDATION_ERROR', 'Invalid payment intent parameters', 400, parsed.error.flatten());
    }
    const idempotencyKey =
      req.headers.get('idempotency-key') || parsed.data.idempotencyKey || `pi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const res = getPayStore().createPaymentIntent({
      merchantId: merchant.id,
      ...parsed.data,
      idempotencyKey,
    });
    return jsonOk(
      {
        paymentIntent: res.intent,
        checkoutUrl: `/pay/checkout/${res.intent.id}`,
        deduplicated: res.deduplicated,
      },
      res.deduplicated ? 200 : 201,
    );
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('PAYMENT_CREATE_FAILED', err instanceof Error ? err.message : 'Unable to create payment intent', 500);
  }
}
