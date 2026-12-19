import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

const refundSchema = z.object({
  amountCredits: z.number().int().positive(),
  reason: z.string().max(300).optional(),
  idempotencyKey: z.string().min(4).max(128).optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'refunds:write');
    const { id } = await context.params;
    const body = await req.json();
    const parsed = refundSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError('VALIDATION_ERROR', 'Invalid refund payload', 400, parsed.error.flatten());
    }
    const idempotencyKey =
      req.headers.get('idempotency-key') || parsed.data.idempotencyKey || `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const res = getPayStore().refundPaymentIntent({
      merchantId: merchant.id,
      paymentId: id,
      amountCredits: parsed.data.amountCredits,
      reason: parsed.data.reason,
      idempotencyKey,
    });
    return jsonOk(res, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('REFUND_FAILED', 'Unable to refund payment', 500);
  }
}
