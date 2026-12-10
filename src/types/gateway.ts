export type Currency = 'INR' | 'USD' | 'EUR';

export type PaymentMethod = 'CARD' | 'UPI' | 'NETBANKING' | 'WALLET' | 'COD';

export type TransactionStatus =
  | 'INITIATED'
  | 'PENDING_3DS'
  | 'CAPTURED'
  | 'FAILED'
  | 'BLOCKED'
  | 'REFUNDED'
  | 'EXPIRED';

export type RiskDecision = 'ALLOW' | 'CHALLENGE_3DS' | 'BLOCK';

export type ThreeDsStatus = 'NOT_REQUIRED' | 'CHALLENGED' | 'AUTHENTICATED' | 'FAILED';

export type WebhookStatus = 'PENDING' | 'DELIVERED' | 'FAILED' | 'SKIPPED';

export type CardNetwork = 'VISA' | 'MASTERCARD' | 'AMEX' | 'RUPAY' | 'DISCOVER' | 'UNKNOWN';

export type UpiVerificationMode = 'MANUAL_REVIEW' | 'AUTO_CAPTURE';

export type CardAcquirer = 'SANDBOX' | 'STRIPE' | 'RAZORPAY' | 'CASHFREE';

export interface MerchantConfig {
  ownerId: string;
  brandName: string;
  supportEmail: string;
  accentColor: string;
  currency: Currency;
  upiVpa: string;
  upiVerificationMode: UpiVerificationMode;
  payoutAccountName: string;
  payoutBankName: string;
  payoutAccountNumber: string;
  payoutIfscOrSwift: string;
  cardAcquirer: CardAcquirer;
  webhookUrl: string;
  publishableKey: string;
  secretKeyHint: string;
  enabledMethods: PaymentMethod[];
  maxTransactionAmount: number;
  threeDsThreshold: number;
  velocityLimitPerMin: number;
  codMaxAmount: number;
  blockedBins: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TransactionRecord {
  id: string;
  ownerId: string;
  orderId: string;
  amount: number;
  currency: Currency;
  method: PaymentMethod;
  status: TransactionStatus;
  customerName: string;
  customerEmail: string;
  instrumentSummary: string;
  tokenId: string;
  utr: string;
  riskScore: number;
  riskDecision: RiskDecision;
  riskReasons: string[];
  deviceFingerprint: string;
  threeDsStatus: ThreeDsStatus;
  webhookStatus: WebhookStatus;
  createdAt: string;
  updatedAt: string;
}

export interface BannedDevice {
  id: string;
  ownerId: string;
  fingerprint: string;
  reason: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDelivery {
  id: string;
  ownerId: string;
  transactionId: string;
  event: string;
  endpoint: string;
  signature: string;
  status: 'DELIVERED' | 'FAILED' | 'SIMULATED';
  httpCode: number;
  payloadSummary: string;
  createdAt: string;
}

export interface RiskEvaluation {
  score: number;
  decision: RiskDecision;
  reasons: string[];
}

export interface CheckoutSessionDraft {
  orderId: string;
  amount: number;
  currency: Currency;
  customerName: string;
  customerEmail: string;
  description: string;
}
