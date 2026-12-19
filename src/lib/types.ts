export type WalletStatus = 'ACTIVE' | 'FROZEN' | 'CLOSED';
export type TransactionType =
  | 'PURCHASE'
  | 'TRANSFER'
  | 'REFUND'
  | 'REVERSAL'
  | 'EXCHANGE_BUY'
  | 'EXCHANGE_SELL'
  | 'CONNECT_ALLOCATION'
  | 'CONNECT_REVERSAL'
  | 'PAY_PAYMENT'
  | 'PAY_REFUND';
export type TransactionStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'REFUNDED';
export type PaymentOrderStatus = 'CREATED' | 'PENDING' | 'PAID' | 'FAILED' | 'REFUNDED';

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  username: string | null;
  emailVerified: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WalletRecord {
  id: string;
  userId: string;
  walletId: string;
  availableCredits: number;
  pendingCredits: number;
  status: WalletStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PublicWalletIdentity {
  walletId: string;
  username: string | null;
  displayName: string;
  status: WalletStatus;
}

export interface TransactionRecord {
  id: string;
  reference: string;
  type: TransactionType;
  status: TransactionStatus;
  senderWalletId: string | null;
  senderPublicId: string | null;
  senderLabel: string | null;
  recipientWalletId: string | null;
  recipientPublicId: string | null;
  recipientLabel: string | null;
  amount: number;
  feeAmount: number;
  note: string;
  journalId: string | null;
  direction: 'IN' | 'OUT' | 'SYSTEM';
  createdAt: string;
  updatedAt: string;
}

export interface PaymentOrderRecord {
  id: string;
  orderReference: string;
  provider: string;
  providerOrderId: string;
  providerPaymentId: string | null;
  userId: string;
  walletId: string;
  creditsAmount: number;
  subtotalMinor: number;
  feeMinor: number;
  totalMinor: number;
  currency: string;
  status: PaymentOrderStatus;
  transactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SecuritySettingsRecord {
  userId: string;
  totpEnabled: boolean;
  stepUpThreshold: number;
  lastStepUpAt: string | null;
  suspiciousActivityFlag: boolean;
  updatedAt: string;
}

export interface AuditLogRecord {
  id: string;
  userId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ReconciliationReport {
  walletId: string;
  cachedAvailable: number;
  ledgerComputedBalance: number;
  balanced: boolean;
  totalSystemIssuance: number;
  totalUserCirculating: number;
  circulationMatchesIssuance: boolean;
}
