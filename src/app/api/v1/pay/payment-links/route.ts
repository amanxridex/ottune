import { z } from 'zod';
import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

const linkSchema = z.object({
  productName: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  amountCredits: z.number().int().positive(),
  reusable: z.boolean().optional(),
  reference: z.string().max(120).optional(),
  successUrl: z.string().optional(),
  cancelUrl: z.string().optional(),
  expiresInHours: z.number().int().min(1).max(720).optional(),
});

export async function GET(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:read');
    return jsonOk({ links: getPayStore().listMerchantPaymentLinks(merchant.id) });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('FETCH_FAILED', 'Unable to fetch payment links', 500);
  }
}

export async function POST(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:write');
    const body = await req.json();
    const parsed = linkSchema.safeParse(body);
    if (!parsed.success) {
      return jsonError('VALIDATION_ERROR', 'Invalid payment link parameters', 400, parsed.error.flatten());
    }
    const link = getPayStore().createPaymentLink({ merchantId: merchant.id, ...parsed.data });
    return jsonOk({ paymentLink: link }, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('LINK_CREATE_FAILED', 'Unable to create payment link', 500);
  }
}
