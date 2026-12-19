import { jsonError, jsonOk } from '@/lib/api/http';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { authenticateMerchantRequest } from '@/lib/pay/auth';
import { PayError } from '@/lib/pay/store';

export async function GET(req: Request) {
  try {
    const { merchant } = await authenticateMerchantRequest(req, 'payments:read');
    const wallet = getLedgerStore().getWalletByUserId(merchant.ownerUserId);
    return jsonOk({
      merchantId: merchant.id,
      merchantCode: merchant.merchantCode,
      walletId: merchant.walletPublicId,
      availableCredits: wallet?.availableCredits ?? 0,
      pendingCredits: wallet?.pendingCredits ?? 0,
      environment: merchant.environment,
    });
  } catch (err) {
    if (err instanceof PayError) return jsonError(err.code, err.message, err.status);
    return jsonError('BALANCE_FAILED', 'Unable to fetch merchant balance', 500);
  }
}
