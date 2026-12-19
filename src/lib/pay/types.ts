export type PayMerchantStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED' | 'CLOSED';
export type PayEnvironment = 'SANDBOX' | 'LIVE';
export type PayIntentStatus =
  | 'CREATED'
  | 'REQUIRES_AUTHORIZATION'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'CANCELLED'
  | 'EXPIRED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED'
  | 'RECONCILIATION_REQUIRED';

export type PayWebhookEventType =
  | 'payment.created'
  | 'payment.authorized'
  | 'payment.captured'
  | 'payment.failed'
  | 'payment.cancelled'
  | 'payment.expired'
  | 'payment.refunded'
  | 'settlement.completed';

export interface PayFeeSchedule {
  id: string;
  version: string;
  name: string;
  percentageBps: number;
  fixedFeeCredits: number;
  minFeeCredits: number;
  maxFeeCredits: number | null;
  refundFeeOnRefund: boolean;
  active: boolean;
}

export interface PayMerchant {
  id: string;
  merchantCode: string;
  ownerUserId: string;
  walletDbId: string;
  walletPublicId: string;
  businessName: string;
  displayName: string;
  description: string;
  websiteUrl: string;
  logoUrl: string;
  contactEmail: string;
  category: string;
  status: PayMerchantStatus;
  environment: PayEnvironment;
  feeScheduleId: string;
  verifiedCommercial: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PayPaymentLink {
  id: string;
  code: string;
  merchantId: string;
  environment: PayEnvironment;
  productName: string;
  description: string;
  amountCredits: number;
  reusable: boolean;
  reference: string;
  successUrl: string;
  cancelUrl: string;
  active: boolean;
  expiresAt: string | null;
  url: string;
  createdAt: string;
}

export interface PayPaymentIntent {
  id: string;
  paymentReference: string;
  merchantId: string;
  merchantDisplayName?: string;
  merchantLogoUrl?: string;
  paymentLinkId: string | null;
  customerUserId: string | null;
  customerWalletPublicId: string | null;
  environment: PayEnvironment;
  amountCredits: number;
  feeCredits: number;
  merchantNetCredits: number;
  refundedCredits: number;
  feeScheduleId: string;
  feePercentageBps: number;
  feeRefundPolicy: boolean;
  description: string;
  merchantReference: string;
  successUrl: string;
  cancelUrl: string;
  status: PayIntentStatus;
  expiresAt: string;
  authorizedAt: string | null;
  capturedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PayRefundRecord {
  id: string;
  refundReference: string;
  paymentIntentId: string;
  merchantId: string;
  amountCredits: number;
  feeRefundedCredits: number;
  reason: string;
  status: string;
  createdAt: string;
}

export interface PayApiKeyRecord {
  id: string;
  merchantId: string;
  environment: PayEnvironment;
  label: string;
  publishableKey: string;
  keyPrefix: string;
  scopes: string[];
  active: boolean;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface PayWebhookEndpointRecord {
  id: string;
  merchantId: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PayWebhookDeliveryRecord {
  id: string;
  eventId: string;
  eventType: string;
  endpointId: string;
  endpointUrl: string;
  attemptCount: number;
  httpStatus: number | null;
  status: string;
  lastError: string;
  deliveredAt: string | null;
  createdAt: string;
}

export interface PaySettlementRecord {
  id: string;
  settlementReference: string;
  merchantId: string;
  paymentIntentId: string;
  paymentReference: string;
  grossCredits: number;
  feeCredits: number;
  netCredits: number;
  journalId: string;
  status: string;
  createdAt: string;
}

export interface PayDashboardSummary {
  merchant: PayMerchant;
  walletBalanceCredits: number;
  lockedCredits: number;
  totalVolumeCredits: number;
  successfulCount: number;
  pendingCount: number;
  totalRefundedCredits: number;
  totalFeesCredits: number;
}
