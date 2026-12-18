import QRCode from 'qrcode';

const WALLET_ID_REGEX = /^OTT-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i;

export function buildOttuneQrPayload(walletId: string, amount?: number | null): string {
  const normalized = walletId.trim().toUpperCase();
  if (!WALLET_ID_REGEX.test(normalized)) {
    throw new Error('Invalid Ottune wallet ID format');
  }
  const base = `ottune://wallet/receive?address=${encodeURIComponent(normalized)}`;
  if (amount && Number.isInteger(amount) && amount > 0) {
    return `${base}&amount=${amount}`;
  }
  return base;
}

export function parseOttuneQrPayload(raw: string): { address: string; amount: number | null } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Direct wallet ID pasted or scanned
  if (WALLET_ID_REGEX.test(trimmed)) {
    return { address: trimmed.toUpperCase(), amount: null };
  }

  // Standardized ottune://wallet/receive?address=...&amount=...
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ottune:') return null;
    const address = parsed.searchParams.get('address')?.trim().toUpperCase() || '';
    if (!WALLET_ID_REGEX.test(address)) return null;

    const amtParam = parsed.searchParams.get('amount');
    let amount: number | null = null;
    if (amtParam !== null && amtParam !== '') {
      const n = Number(amtParam);
      if (Number.isInteger(n) && n > 0) {
        amount = n;
      }
    }
    return { address, amount };
  } catch {
    return null;
  }
}

export async function generateQrDataUrl(payload: string): Promise<string> {
  return QRCode.toDataURL(payload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 320,
    color: {
      dark: '#09090b',
      light: '#ffffff',
    },
  });
}
