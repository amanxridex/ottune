import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:write');
    const { id } = await context.params;
    const intent = getPayStore().cancelPaymentIntent(merchant.id, id);
    return jsonOk({ paymentIntent: intent });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('CANCEL_FAILED', 'Unable to cancel payment', 500);
  }
}
