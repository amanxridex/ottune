export type ConnectIntegrationStatus = 'SANDBOX' | 'READ_ONLY' | 'AUTHORIZED' | 'UNAVAILABLE';
export type ConnectPricingSyncStatus = 'PENDING' | 'SYNCED' | 'STALE' | 'ERROR' | 'MANUAL_IMPORT';
export type ConnectVerificationStatus =
  | 'UNVERIFIED'
  | 'DOCUMENTED_ONLY'
  | 'VERIFIED_READ_ONLY'
  | 'VERIFIED_AUTHORIZED';
export type ConnectEnvironment = 'SANDBOX' | 'LIVE';
export type ConnectPriceSourceType = 'OFFICIAL_API' | 'ADMIN_IMPORT' | 'SANDBOX_REFERENCE';
export type ConnectQuoteStatus = 'ACTIVE' | 'USED' | 'EXPIRED' | 'REJECTED';
export type ConnectAllocationState =
  | 'QUOTED'
  | 'RESERVED'
  | 'SUBMITTED'
  | 'PROCESSING'
  | 'SETTLED'
  | 'FAILED'
  | 'REVERSAL_PENDING'
  | 'REVERSED'
  | 'RECONCILIATION_REQUIRED';
export type ConnectSettlementStatus =
  | 'SETTLED'
  | 'FAILED'
  | 'REVERSED'
  | 'RECONCILIATION_REQUIRED'
  | 'PROCESSING';
export type ConnectUsageType = 'STANDARD' | 'CACHED_HEAVY' | 'REASONING' | 'BATCH';

export interface ConnectCreditDenomination {
  assetId: string;
  version: string;
  issuer: string;
  unitDenomination: string;
  redemptionValueMinorInr: number;
  backingType: 'SANDBOX_INTERNAL' | 'RESERVE_BACKED';
  transferabilityRules: string;
  expirationRules: string;
  redemptionEligibility: string;
  reserveStatus: 'SANDBOX_ISOLATED' | 'VERIFIED' | 'SUSPENDED';
}

export interface ConnectProviderCapability {
  capabilityKey: string;
  supported: boolean;
  mode: ConnectIntegrationStatus;
  notes: string;
}

export interface ConnectProviderRecord {
  id: string;
  displayName: string;
  websiteUrl: string;
  docsUrl: string;
  pricingDocsUrl: string;
  integrationMethods: string[];
  integrationStatus: ConnectIntegrationStatus;
  pricingSyncStatus: ConnectPricingSyncStatus;
  supportedCurrencies: string[];
  creditDepositSupported: boolean;
  transferRestrictions: string;
  verificationStatus: ConnectVerificationStatus;
  environment: ConnectEnvironment;
  redemptionEnabled: boolean;
  capabilities: ConnectProviderCapability[];
  lastVerifiedAt: string | null;
  lastKnownBalanceMicroUsd: number | null;
  balanceSource: string;
}

export interface ConnectModelRecord {
  id: string;
  providerId: string;
  modelSlug: string;
  displayName: string;
  modality: string;
  contextWindowTokens: number | null;
  status: 'ACTIVE' | 'DEPRECATED' | 'UNAVAILABLE';
  latestPrice: ConnectPriceSnapshot | null;
}

export interface ConnectPriceSnapshot {
  id: string;
  snapshotVersion: string;
  providerId: string;
  modelId: string;
  sourceType: ConnectPriceSourceType;
  sourceUrl: string;
  currency: string;
  inputPricePer1mMicroUsd: number;
  outputPricePer1mMicroUsd: number;
  cachedInputPricePer1mMicroUsd: number | null;
  reasoningPricePer1mMicroUsd: number | null;
  contextTierThresholdTokens: number | null;
  contextTierInputMicroUsd: number | null;
  contextTierOutputMicroUsd: number | null;
  toolCallFeeMicroUsd: number;
  imageUnitPriceMicroUsd: number | null;
  audioMinutePriceMicroUsd: number | null;
  batchDiscountBps: number;
  providerFeeBps: number;
  verified: boolean;
  validFrom: string;
  expiresAt: string;
  createdAt: string;
}

export interface ConnectFxRate {
  id: string;
  baseCurrency: string;
  quoteCurrency: string;
  rateScaled: number;
  scale: number;
  spreadBps: number;
  source: string;
  validFrom: string;
  expiresAt: string;
}

export interface ConnectConversionQuote {
  id: string;
  quoteReference: string;
  userId: string;
  walletId: string;
  providerId: string;
  modelId: string | null;
  priceSnapshotId: string;
  fxRateId: string | null;
  assetId: string;
  environment: ConnectEnvironment;
  redemptionMethod: string;
  usageType: ConnectUsageType;
  creditsAmount: number;
  redemptionValueMinorInr: number;
  providerBudgetMicroUsd: number;
  estimatedProviderCostMicroUsd: number;
  processingFeeMicroUsd: number;
  fxCostMicroUsd: number;
  riskBufferMicroUsd: number;
  platformMarginMicroUsd: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  restrictions: string;
  status: ConnectQuoteStatus;
  expiresAt: string;
  createdAt: string;
}

export interface ConnectAllocation {
  id: string;
  allocationReference: string;
  quoteId: string;
  userId: string;
  walletId: string;
  providerId: string;
  modelId: string | null;
  environment: ConnectEnvironment;
  redemptionMethod: string;
  creditsAmount: number;
  providerBudgetMicroUsd: number;
  state: ConnectAllocationState;
  externalSettlementRef: string | null;
  failureReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectSettlement {
  id: string;
  settlementReference: string;
  allocationId: string;
  allocationReference: string;
  providerId: string;
  environment: ConnectEnvironment;
  settlementMode: 'SANDBOX_SIM' | 'AUTHORIZED_LIVE';
  settlementJournalId: string | null;
  reversalJournalId: string | null;
  walletTransactionId: string | null;
  externalReference: string | null;
  creditsAmount: number;
  providerBudgetMicroUsd: number;
  status: ConnectSettlementStatus;
  details: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ConnectReserveRecord {
  id: string;
  environment: ConnectEnvironment;
  currency: string;
  providerId: string | null;
  verifiedReserveMicroUsd: number;
  reservedObligationMicroUsd: number;
  settledObligationMicroUsd: number;
  platformFeeRevenueMicroUsd: number;
  unreconciledObligationMicroUsd: number;
  maxExposureMicroUsd: number;
  redemptionsSuspended: boolean;
  updatedAt: string;
}

export interface ConnectReconciliationReport {
  id: string;
  environment: ConnectEnvironment;
  status: 'BALANCED' | 'DISCREPANCY';
  outstandingCredits: number;
  escrowCreditsLedger: number;
  verifiedReserveMicroUsd: number;
  reservedObligationMicroUsd: number;
  unreconciledCount: number;
  discrepancyDetails: Record<string, unknown>;
  createdAt: string;
}

export interface ProviderAdapterCapabilities {
  listModels: boolean;
  syncPricing: boolean;
  lookupBalance: boolean;
  directAccountDeposit: boolean;
  sandboxRedemption: boolean;
  liveAuthorizedRedemption: boolean;
}

export interface ProviderAdapter {
  readonly providerId: string;
  readonly displayName: string;
  getCapabilities(): ProviderAdapterCapabilities;
  getModels(): Promise<Array<{
    modelSlug: string;
    displayName: string;
    modality: string;
    contextWindowTokens: number | null;
    inputPricePer1mMicroUsd: number;
    outputPricePer1mMicroUsd: number;
    cachedInputPricePer1mMicroUsd?: number | null;
    sourceType: ConnectPriceSourceType;
    sourceUrl: string;
  }>>;
  getPricing(): Promise<{ available: boolean; source: string; notes: string }>;
  getBalance(): Promise<{ available: boolean; balanceMicroUsd: number | null; source: string }>;
  verifyConnection(): Promise<{ status: ConnectIntegrationStatus; verified: boolean; details: string }>;
  createRedemptionQuote(params: { creditsAmount: number; modelSlug: string }): Promise<{
    supported: boolean;
    reason?: string;
  }>;
  executeAuthorizedRedemption(params: {
    allocationRef: string;
    providerBudgetMicroUsd: number;
    modelSlug: string | null;
    sandboxMode: boolean;
  }): Promise<{
    outcome: 'SETTLED' | 'FAILED' | 'UNKNOWN';
    externalReference: string | null;
    message: string;
  }>;
  getSettlementStatus(externalReference: string): Promise<{
    status: ConnectSettlementStatus;
    details: string;
  }>;
  reconcileSettlement(externalReference: string): Promise<{
    matched: boolean;
    details: string;
  }>;
}
