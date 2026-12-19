export type ExchangeAssetStatus = 'ACTIVE' | 'PAUSED' | 'DEPRECATED';
export type ExchangeMarketStatus = 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
export type ExchangeOrderSide = 'BUY' | 'SELL';
export type ExchangeOrderType = 'LIMIT' | 'MARKET';
export type ExchangeOrderStatus =
  | 'OPEN'
  | 'PARTIALLY_FILLED'
  | 'FILLED'
  | 'CANCELLED'
  | 'REJECTED'
  | 'EXPIRED';
export type ExchangeReservationType = 'CREDITS' | 'FUNDS';
export type ExchangeReservationStatus = 'ACTIVE' | 'PARTIAL' | 'RELEASED' | 'CONSUMED';
export type ExchangeSettlementStatus = 'SETTLED' | 'FAILED' | 'REVERSED';
export type ExchangeFeeRole = 'BUYER' | 'SELLER';
export type ExchangeAuditSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export interface ExchangeAsset {
  id: string;
  symbol: string;
  name: string;
  issuer: string;
  unitDefinition: string;
  transferable: boolean;
  backingType: string;
  redemptionRestrictions: string;
  expiresAt: string | null;
  availableSupply: number;
  status: ExchangeAssetStatus;
}

export interface ExchangeMarket {
  id: string;
  baseAssetId: string;
  baseAssetSymbol: string;
  quoteCurrency: string;
  quoteUnit: string;
  priceTickMinor: number;
  minOrderCredits: number;
  maxOrderCredits: number;
  buyerFeeBps: number;
  sellerFeeBps: number;
  defaultMaxSlippageBps: number;
  status: ExchangeMarketStatus;
  suspensionReason: string;
  latestPriceMinor: number | null;
  bestBidMinor: number | null;
  bestAskMinor: number | null;
  volume24hCredits: number;
  volume24hMinor: number;
  tradeCount24h: number;
}

export interface ExchangeOrderBookLevel {
  priceMinor: number;
  quantity: number;
  orderCount: number;
  totalMinor: number;
}

export interface ExchangeOrderBook {
  marketId: string;
  bids: ExchangeOrderBookLevel[];
  asks: ExchangeOrderBookLevel[];
  spreadMinor: number | null;
  bestBidMinor: number | null;
  bestAskMinor: number | null;
  updatedAt: string;
}

export interface ExchangeOrder {
  id: string;
  orderReference: string;
  marketId: string;
  userId: string;
  walletId: string;
  side: ExchangeOrderSide;
  orderType: ExchangeOrderType;
  limitPriceMinor: number | null;
  maxSlippageBps: number;
  quantity: number;
  filledQuantity: number;
  remainingQuantity: number;
  reservedAmount: number;
  reservedUnit: 'OTT_CREDIT' | 'INR_MINOR';
  feeBps: number;
  status: ExchangeOrderStatus;
  rejectionReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface ExchangeTrade {
  id: string;
  tradeReference: string;
  marketId: string;
  buyOrderId: string;
  sellOrderId: string;
  buyerWalletPublicId: string;
  sellerWalletPublicId: string;
  settlementId: string;
  quantity: number;
  priceMinor: number;
  grossMinor: number;
  buyerFeeMinor: number;
  sellerFeeMinor: number;
  totalFeeMinor: number;
  sellerProceedsMinor: number;
  makerSide: ExchangeOrderSide;
  executedAt: string;
}

export interface ExchangeUserTrade extends ExchangeTrade {
  role: ExchangeFeeRole;
  userFeeMinor: number;
  netCashDeltaMinor: number;
  creditDelta: number;
}

export interface ExchangeSettlement {
  id: string;
  settlementReference: string;
  marketId: string;
  tradeReference: string;
  creditJournalId: string;
  fundsJournalId: string;
  buyerTransactionId: string | null;
  sellerTransactionId: string | null;
  quantity: number;
  priceMinor: number;
  grossMinor: number;
  buyerFeeMinor: number;
  sellerFeeMinor: number;
  totalFeeMinor: number;
  sellerProceedsMinor: number;
  role: ExchangeFeeRole;
  status: ExchangeSettlementStatus;
  createdAt: string;
}

export interface ExchangeFeeRecord {
  id: string;
  marketId: string;
  tradeId: string;
  tradeReference: string;
  feeRole: ExchangeFeeRole;
  feeBps: number;
  amountMinor: number;
  currency: string;
  createdAt: string;
}

export interface ExchangePricePoint {
  tradeId: string;
  priceMinor: number;
  quantity: number;
  recordedAt: string;
}

export interface ExchangeUserBalances {
  walletId: string;
  availableCredits: number;
  lockedCredits: number;
  availableFundsMinor: number;
  lockedFundsMinor: number;
  currency: string;
}

export interface ExchangeReconciliationReport {
  totalCreditsIssued: number;
  totalCreditsAvailable: number;
  totalCreditsEscrowed: number;
  creditEscrowLedgerBalance: number;
  creditsBalanced: boolean;
  totalFundsIssuedMinor: number;
  totalFundsAvailableMinor: number;
  totalFundsEscrowedMinor: number;
  fundsEscrowLedgerBalanceMinor: number;
  totalExchangeFeesMinor: number;
  fundsBalanced: boolean;
}

export interface PlaceOrderResult {
  order: ExchangeOrder;
  trades: ExchangeTrade[];
  balances: ExchangeUserBalances;
  deduplicated: boolean;
}

// ---------------------------------------------------------------------------
// Future integration interfaces (NOT operational in V1)
// ---------------------------------------------------------------------------

/** Provider-specific credit conversion & redemption (planned: Ottune Connect). */
export interface OttuneConnectAdapter {
  readonly operational: false;
  quoteRedemption(params: {
    assetId: string;
    providerId: string;
    modelId: string;
    estimatedProviderTokens: number;
  }): Promise<{ ottCreditsRequired: number; redemptionCostMinor: number; currency: string }>;
}

/** Future OpenRouter settlement adapter (not operational in V1). */
export interface OpenRouterSettlementAdapter {
  readonly operational: false;
  settleUsage(params: {
    requestId: string;
    modelId: string;
    promptTokens: number;
    completionTokens: number;
  }): Promise<{ settlementRef: string; costMinor: number }>;
}

/** Future authorized AI provider adapter (not operational in V1). */
export interface AuthorizedProviderAdapter {
  readonly operational: false;
  readonly providerName: string;
  verifyEligibility(assetId: string): Promise<boolean>;
}

/** Future Ottune Pay checkout settlement interface (not operational in V1). */
export interface OttunePayAdapter {
  readonly operational: false;
  authorizePayment(params: { walletId: string; creditsAmount: number; merchantId: string }): Promise<string>;
}

/** Future Ottune SDK programmatic interface (not operational in V1). */
export interface OttuneSdkAdapter {
  readonly operational: false;
  getMarketQuote(marketId: string): Promise<{ bestBidMinor: number | null; bestAskMinor: number | null }>;
}
