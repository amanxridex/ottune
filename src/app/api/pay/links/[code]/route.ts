import { jsonError, jsonOk } from '@/lib/api/http';
import { getPayStore, PayError } from '@/lib/pay/store';

export async function POST(
  _req: Request,
  context: { params: Promise<{ code: string }> },
) {
  const { code } = await context.params;
  const pay = getPayStore();
  const link = pay.getPaymentLinkByCode(code);
  if (!link || !link.active) {
    return jsonError('LINK_NOT_FOUND', 'Payment link not found or inactive', 404);
  }
  if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
    return jsonError('LINK_EXPIRED', 'Payment link has expired', 422);
  }

  try {
    const { intent } = pay.createPaymentIntent({
      merchantId: link.merchantId,
      paymentLinkId: link.id,
      amountCredits: link.amountCredits,
      description: link.description || link.productName,
      merchantReference: link.reference || link.code,
      successUrl: link.successUrl,
      cancelUrl: link.cancelUrl,
      idempotencyKey: `link-${link.code}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    });
    return jsonOk({ paymentId: intent.id, checkoutUrl: `/pay/checkout/${intent.id}` }, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('CHECKOUT_CREATE_FAILED', 'Unable to initialize checkout', 500);
  }
}
