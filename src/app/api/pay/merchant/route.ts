import { z } from 'zod';
import { getAuthenticatedUser } from '@/lib/auth/session';
import { jsonError, jsonOk } from '@/lib/api/http';
import { getPayStore, PayError } from '@/lib/pay/store';

const registerSchema = z.object({
  businessName: z.string().min(2).max(120),
  displayName: z.string().min(2).max(80),
  description: z.string().max(400).optional(),
  websiteUrl: z.string().optional(),
  logoUrl: z.string().optional(),
  contactEmail: z.string().email(),
  category: z.string().max(60).optional(),
});

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const pay = getPayStore();
  const dashboard = pay.getMerchantDashboard(user.id);
  if (!dashboard) {
    return jsonOk({ registered: false, dashboard: null });
  }
  return jsonOk({
    registered: true,
    dashboard,
    apiKeys: pay.listApiKeys(user.id),
    paymentLinks: pay.listMerchantPaymentLinks(dashboard.merchant.id),
    transactions: pay.listMerchantTransactions(dashboard.merchant.id),
    settlements: pay.listMerchantSettlements(dashboard.merchant.id),
    webhookEndpoints: pay.listMerchantWebhookEndpoints(dashboard.merchant.id),
    webhookDeliveries: pay.listMerchantWebhookDeliveries(dashboard.merchant.id),
  });
}

export async function POST(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonError('INVALID_JSON', 'Invalid JSON body', 400);
  }
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError('VALIDATION_ERROR', 'Invalid merchant details', 400, parsed.error.flatten());
  }

  try {
    const created = getPayStore().registerMerchant({ userId: user.id, ...parsed.data });
    return jsonOk(created, 201);
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('MERCHANT_REGISTER_FAILED', 'Unable to register merchant', 500);
  }
}
