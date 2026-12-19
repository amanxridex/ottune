import { jsonError, jsonOk } from '@/lib/api/http';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { getPayStore, PayError } from '@/lib/pay/store';

export async function GET(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:read');
    const pay = getPayStore();
    return jsonOk({
      transactions: pay.listMerchantTransactions(merchant.id),
      settlements: pay.listMerchantSettlements(merchant.id),
    });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('FETCH_FAILED', 'Unable to fetch merchant transactions', 500);
  }
}
