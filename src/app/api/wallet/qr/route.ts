import { getAuthenticatedUser } from '@/lib/auth/session';
import { getLedgerStore } from '@/lib/db/sqlite-ledger';
import { buildOttuneQrPayload, generateQrDataUrl } from '@/lib/qr';
import { jsonError, jsonOk } from '@/lib/api/http';

export async function GET(req: Request) {
  const user = await getAuthenticatedUser(req);
  if (!user) return jsonError('UNAUTHORIZED', 'Authentication required', 401);

  const wallet = getLedgerStore().getWalletByUserId(user.id);
  if (!wallet) return jsonError('WALLET_NOT_FOUND', 'Wallet not found', 404);

  const url = new URL(req.url);
  const amountParam = url.searchParams.get('amount');
  let amount: number | null = null;
  if (amountParam !== null && amountParam !== '') {
    const parsed = Number(amountParam);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      return jsonError('INVALID_AMOUNT', 'Requested amount must be a positive integer', 400);
    }
    amount = parsed;
  }

  const payload = buildOttuneQrPayload(wallet.walletId, amount);
  const qrDataUrl = await generateQrDataUrl(payload);

  return jsonOk({
    walletId: wallet.walletId,
    payload,
    qrDataUrl,
    amount,
  });
}
