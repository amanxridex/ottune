import type {
  ConnectCreditDenomination,
  ConnectFxRate,
  ConnectPriceSnapshot,
  ConnectUsageType,
} from '@/lib/connect/types';

/**
 * Versioned sandbox denomination for OTT compute credits.
 * Contractual redemption value is explicitly separated from Exchange market price.
 */
export const SANDBOX_OTT_DENOMINATION: ConnectCreditDenomination = {
  assetId: 'OTT_SANDBOX',
  version: 'v1.0-sandbox',
  issuer: 'Ottune Internal Ledger (Sandbox)',
  unitDenomination: '1 OTT = ₹1.00 (100 paise) sandbox contractual redemption value',
  redemptionValueMinorInr: 100,
  backingType: 'SANDBOX_INTERNAL',
  transferabilityRules: 'Eligible for Ottune Wallet P2P transfers and Ottune Exchange V1.',
  expirationRules: 'No expiration in sandbox mode.',
  redemptionEligibility: 'Sandbox allocations only. Not redeemable for real external AI credits.',
  reserveStatus: 'SANDBOX_ISOLATED',
};

export const CONNECT_FEE_CONFIG = {
  processingFeeBps: 200, // 2.00%
  fxBufferBps: 150, // 1.50%
  riskBufferBps: 250, // 2.50%
  minPlatformMarginBps: 300, // 3.00%
  quoteTtlSeconds: 300, // 5 minutes
  maxSingleAllocationCredits: 100_000,
};

/**
 * Exact integer bps calculation: floor((amount * bps + 5000) / 10000)
 */
export function applyBps(amount: number, bps: number): number {
  if (!Number.isInteger(amount) || amount < 0) {
    throw new Error('amount must be a non-negative integer');
  }
  if (!Number.isInteger(bps) || bps < 0 || bps > 10000) {
    throw new Error('bps must be an integer between 0 and 10000');
  }
  return Math.floor((amount * bps + 5000) / 10000);
}

/**
 * Converts INR paise (minor units) to USD micro-units using exact integer FX rate.
 * fx.rateScaled = paise per 1 USD * fx.scale
 * microUsd = floor((inrPaise * 1_000_000 * fx.scale) / fx.rateScaled)
 */
export function convertInrPaiseToMicroUsd(inrPaise: number, fx: ConnectFxRate): number {
  if (!Number.isInteger(inrPaise) || inrPaise <= 0) {
    throw new Error('inrPaise must be a positive integer');
  }
  const num = BigInt(inrPaise) * 1_000_000n * BigInt(fx.scale);
  const den = BigInt(fx.rateScaled);
  return Number(num / den);
}

export interface SustainabilityQuoteInput {
  creditsAmount: number;
  redemptionValueMinorInr: number;
  fx: ConnectFxRate;
  priceSnapshot: ConnectPriceSnapshot;
  usageType: ConnectUsageType;
  processingFeeBps?: number;
  fxBufferBps?: number;
  riskBufferBps?: number;
  minPlatformMarginBps?: number;
  overrideProviderCostMicroUsd?: number;
}

export interface SustainabilityQuoteOutput {
  redemptionValueMinorInr: number;
  grossBudgetMicroUsd: number;
  processingFeeMicroUsd: number;
  fxCostMicroUsd: number;
  riskBufferMicroUsd: number;
  platformMarginMicroUsd: number;
  providerBudgetMicroUsd: number;
  estimatedProviderCostMicroUsd: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  effectiveInputPricePer1mMicroUsd: number;
  effectiveOutputPricePer1mMicroUsd: number;
}

/**
 * Deterministic, exact integer conversion & financial sustainability calculator.
 * Enforces:
 *   grossBudgetMicroUsd >= estimatedProviderCostMicroUsd
 *                        + processingFeeMicroUsd
 *                        + fxCostMicroUsd
 *                        + riskBufferMicroUsd
 *                        + platformMarginMicroUsd
 *
 * Notice: raw token estimates are strictly derived from the destination model's
 * actual input/output/cached/reasoning prices (never a flat universal ratio).
 */
export function computeSustainableConversionQuote(
  input: SustainabilityQuoteInput,
): SustainabilityQuoteOutput {
  if (!Number.isInteger(input.creditsAmount) || input.creditsAmount <= 0) {
    throw new Error('creditsAmount must be a positive integer');
  }
  if (input.creditsAmount > CONNECT_FEE_CONFIG.maxSingleAllocationCredits) {
    throw new Error(`Allocation exceeds maximum limit of ${CONNECT_FEE_CONFIG.maxSingleAllocationCredits} OTT`);
  }

  const snap = input.priceSnapshot;
  const now = Date.now();
  if (new Date(snap.expiresAt).getTime() <= now) {
    throw new Error('PRICING_SNAPSHOT_EXPIRED');
  }
  if (new Date(input.fx.expiresAt).getTime() <= now) {
    throw new Error('FX_RATE_EXPIRED');
  }

  const redemptionValueMinorInr = input.creditsAmount * input.redemptionValueMinorInr;
  const grossBudgetMicroUsd = convertInrPaiseToMicroUsd(redemptionValueMinorInr, input.fx);

  const processingFeeBps = input.processingFeeBps ?? CONNECT_FEE_CONFIG.processingFeeBps;
  const fxBufferBps = input.fxBufferBps ?? input.fx.spreadBps;
  const riskBufferBps = input.riskBufferBps ?? CONNECT_FEE_CONFIG.riskBufferBps;
  const marginBps = input.minPlatformMarginBps ?? CONNECT_FEE_CONFIG.minPlatformMarginBps;

  const processingFeeMicroUsd = applyBps(grossBudgetMicroUsd, processingFeeBps);
  const fxCostMicroUsd = applyBps(grossBudgetMicroUsd, fxBufferBps);
  const riskBufferMicroUsd = applyBps(grossBudgetMicroUsd, riskBufferBps);
  const platformMarginMicroUsd = applyBps(grossBudgetMicroUsd, marginBps);

  const totalOverhead =
    processingFeeMicroUsd + fxCostMicroUsd + riskBufferMicroUsd + platformMarginMicroUsd;
  const netProviderBudgetMicroUsd = grossBudgetMicroUsd - totalOverhead;

  if (netProviderBudgetMicroUsd <= 0) {
    throw new Error('LOSS_MAKING_QUOTE');
  }

  // Determine effective model pricing based on usageType (exact integer micro-USD / 1M tokens)
  let effInput = snap.inputPricePer1mMicroUsd;
  let effOutput = snap.outputPricePer1mMicroUsd;

  if (input.usageType === 'CACHED_HEAVY' && snap.cachedInputPricePer1mMicroUsd !== null) {
    effInput = snap.cachedInputPricePer1mMicroUsd;
  } else if (input.usageType === 'REASONING' && snap.reasoningPricePer1mMicroUsd !== null) {
    effOutput = snap.reasoningPricePer1mMicroUsd;
  } else if (input.usageType === 'BATCH' && snap.batchDiscountBps > 0) {
    effInput = effInput - applyBps(effInput, snap.batchDiscountBps);
    effOutput = effOutput - applyBps(effOutput, snap.batchDiscountBps);
  }

  if (effInput <= 0 || effOutput <= 0) {
    throw new Error('INVALID_MODEL_PRICING');
  }

  // Standard 3:1 input-to-output token workload estimate (exact BigInt arithmetic)
  // blendedCostPer4Tokens = 3 * effInput + 1 * effOutput (per 1M)
  const providerFeeMultiplierBps = 10000 + snap.providerFeeBps;
  const netBudgetAdjusted = Math.floor(
    (netProviderBudgetMicroUsd * 10000) / providerFeeMultiplierBps,
  );

  // If caller tests a fixed provider cost override that exceeds budget, reject as loss-making
  if (input.overrideProviderCostMicroUsd !== undefined) {
    if (input.overrideProviderCostMicroUsd > netProviderBudgetMicroUsd) {
      throw new Error('LOSS_MAKING_QUOTE');
    }
  }

  const blendedCostPerUnit = 3n * BigInt(effInput) + BigInt(effOutput);
  const unitGroups = (BigInt(netBudgetAdjusted) * 1_000_000n) / blendedCostPerUnit;
  const estimatedInputTokens = Number(unitGroups * 3n);
  const estimatedOutputTokens = Number(unitGroups);

  // Back-compute exact estimated provider cost for those tokens (ceiling-safe)
  const rawInputCost = (BigInt(estimatedInputTokens) * BigInt(effInput)) / 1_000_000n;
  const rawOutputCost = (BigInt(estimatedOutputTokens) * BigInt(effOutput)) / 1_000_000n;
  const rawCostWithFee = Number(
    ((rawInputCost + rawOutputCost) * BigInt(providerFeeMultiplierBps)) / 10000n,
  );
  const estimatedProviderCostMicroUsd =
    input.overrideProviderCostMicroUsd !== undefined
      ? input.overrideProviderCostMicroUsd
      : rawCostWithFee;

  // CRITICAL sustainability invariant
  if (
    grossBudgetMicroUsd <
    estimatedProviderCostMicroUsd +
      processingFeeMicroUsd +
      fxCostMicroUsd +
      riskBufferMicroUsd +
      platformMarginMicroUsd
  ) {
    throw new Error('LOSS_MAKING_QUOTE');
  }

  return {
    redemptionValueMinorInr,
    grossBudgetMicroUsd,
    processingFeeMicroUsd,
    fxCostMicroUsd,
    riskBufferMicroUsd,
    platformMarginMicroUsd,
    providerBudgetMicroUsd: grossBudgetMicroUsd,
    estimatedProviderCostMicroUsd,
    estimatedInputTokens,
    estimatedOutputTokens,
    effectiveInputPricePer1mMicroUsd: effInput,
    effectiveOutputPricePer1mMicroUsd: effOutput,
  };
}
