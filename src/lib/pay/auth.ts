import { getAuthenticatedUser } from '@/lib/auth/session';
import { getPayStore, PayError } from '@/lib/pay/store';
import type { PayMerchant } from '@/lib/pay/types';

export async function authenticateMerchantRequest(
  req: Request,
  requiredScope?: string,
): Promise<{ merchant: PayMerchant; authMode: 'API_KEY' | 'SESSION' }> {
  const apiKeyHeader = req.headers.get('x-ottune-api-key');
  const authHeader = req.headers.get('authorization');
  const bearerKey = authHeader?.startsWith('Bearer ot_sbx_') ? authHeader.slice(7).trim() : null;
  const candidateKey = apiKeyHeader?.trim() || bearerKey;

  const pay = getPayStore();
  if (candidateKey) {
    const { merchant } = pay.authenticateApiKey(candidateKey, requiredScope);
    return { merchant, authMode: 'API_KEY' };
  }

  const user = await getAuthenticatedUser(req);
  if (!user) throw new PayError('UNAUTHORIZED', 'Merchant API key or authenticated session required', 401);
  const merchant = pay.getMerchantByOwner(user.id);
  if (!merchant) throw new PayError('MERCHANT_NOT_FOUND', 'No merchant profile for this account', 404);
  if (merchant.status !== 'ACTIVE') throw new PayError('MERCHANT_INACTIVE', 'Merchant account is not active', 403);
  return { merchant, authMode: 'SESSION' };
}
