export const PURCHASE_LIMITS = {
  minCredits: Number(process.env.OTTUNE_MIN_PURCHASE_CREDITS || 10),
  maxCredits: Number(process.env.OTTUNE_MAX_PURCHASE_CREDITS || 100000),
  pricePerCreditMinor: Number(process.env.OTTUNE_CREDIT_PRICE_MINOR || 100), // 100 paise = ₹1.00 per credit (sandbox)
  feeBasisPoints: Number(process.env.OTTUNE_FEE_BPS || 200), // 2.00%
  currency: process.env.OTTUNE_CURRENCY || 'INR',
};

export interface PurchaseQuote {
  creditsAmount: number;
  subtotalMinor: number;
  feeMinor: number;
  totalMinor: number;
  currency: string;
}

export function calculatePurchaseQuote(creditsAmount: number): PurchaseQuote {
  if (!Number.isInteger(creditsAmount)) {
    throw new Error('Credits amount must be an integer');
  }
  if (creditsAmount < PURCHASE_LIMITS.minCredits || creditsAmount > PURCHASE_LIMITS.maxCredits) {
    throw new Error(
      `Credits amount must be between ${PURCHASE_LIMITS.minCredits} and ${PURCHASE_LIMITS.maxCredits}`,
    );
  }
  const subtotalMinor = creditsAmount * PURCHASE_LIMITS.pricePerCreditMinor;
  const feeMinor = Math.round((subtotalMinor * PURCHASE_LIMITS.feeBasisPoints) / 10000);
  const totalMinor = subtotalMinor + feeMinor;

  return {
    creditsAmount,
    subtotalMinor,
    feeMinor,
    totalMinor,
    currency: PURCHASE_LIMITS.currency,
  };
}
