import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:read');
    const { id } = await context.params;
    const intent = getPayStore().getPaymentIntentById(id);
    if (!intent) return jsonError('PAYMENT_NOT_FOUND', 'Payment intent not found', 404);
    if (intent.merchantId !== merchant.id) {
      return jsonError('FORBIDDEN', 'Payment belongs to another merchant', 403);
    }
    return jsonOk({ paymentIntent: intent });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('PAYMENT_FETCH_FAILED', 'Unable to fetch payment intent', 500);
  }
}
