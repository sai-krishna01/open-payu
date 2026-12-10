import type { Currency } from '../types/gateway';

export interface ConsoleBootstrapInfo {
  apiKeyConfigured: boolean;
  bridgeSecretConfigured: boolean;
  webhookSecretConfigured: boolean;
  gatewayOrigin: string;
  zeroKeyCheckoutEnabled: boolean;
}

export interface LiveServerSessionSummary {
  id: string;
  orderId: string;
  amount: number;
  currency: Currency;
  description: string;
  merchantName: string;
  merchantSupportEmail: string;
  accentColor: string;
  merchantVpa: string;
  payoutAccountName: string;
  payoutBankName: string;
  payoutAccountNumber: string;
  payoutIfscOrSwift: string;
  customerName: string;
  customerEmail: string;
  returnUrl: string;
  status: 'OPEN' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'REFUNDED' | 'REJECTED' | 'EXPIRED';
  autoCaptureOnUtr?: boolean;
  submittedUtr: string;
  submittedRail: 'UPI' | 'BANK_TRANSFER' | 'CARD' | '';
  verifiedBy:
    | 'NONE'
    | 'BANK_ALERT_MATCH'
    | 'BANK_ALERT_ORDER_MATCH'
    | 'BANK_ALERT_AMOUNT_MATCH'
    | 'MERCHANT_MANUAL'
    | 'SANDBOX_AUTO_CAPTURE';
  verifiedAt: string;
  receiptId?: string;
  confirmationId?: string;
  gatewayConfirmed?: boolean;
  confirmationProof?: string;
  refundId?: string;
  refundAmount?: number;
  refundReason?: string;
  refundedAt?: string;
  webhookDeliveryStatus?: 'NONE' | 'DELIVERED' | 'FAILED' | 'SKIPPED';
  webhookHttpCode?: number;
  createdAt: string;
  expiresAt: string;
  checkoutUrl?: string;
  upiUri?: string;
  upiQrDataUrl?: string;
}

export interface GatewayPaymentReceipt {
  receiptId: string;
  confirmationId: string;
  sessionId: string;
  orderId: string;
  amount: number;
  currency: Currency;
  description: string;
  merchantName: string;
  merchantVpa: string;
  merchantSupportEmail: string;
  customerName: string;
  customerEmail: string;
  utr: string;
  rail: string;
  status: 'CONFIRMED';
  verifiedBy: LiveServerSessionSummary['verifiedBy'];
  verifiedAt: string;
  gatewayConfirmed: boolean;
  webhookDeliveryStatus?: 'NONE' | 'DELIVERED' | 'FAILED' | 'SKIPPED';
  confirmationProof: string;
}

export interface LiveBankAlertSummary {
  id: string;
  amount: number;
  currency: Currency;
  utr: string;
  senderHint: string;
  rawSummary: string;
  matchedSessionId: string;
  receivedAt: string;
}

let cachedBootstrap: ConsoleBootstrapInfo | null = null;

export async function getConsoleBootstrap(): Promise<ConsoleBootstrapInfo> {
  if (cachedBootstrap) return cachedBootstrap;
  const res = await fetch('/api/gateway/console-bootstrap');
  if (!res.ok) {
    return {
      apiKeyConfigured: false,
      bridgeSecretConfigured: false,
      webhookSecretConfigured: false,
      gatewayOrigin: typeof window !== 'undefined' ? window.location.origin : '',
      zeroKeyCheckoutEnabled: true,
    };
  }
  const data = (await res.json()) as ConsoleBootstrapInfo;
  cachedBootstrap = data;
  return data;
}

export async function merchantApiFetch(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'AegisPayConsole');
  return fetch(path, { ...init, headers });
}

export interface BankHookInfo {
  hookPath: string;
  hookUrl: string;
  enabled: boolean;
}

export async function getPersonalBankHook(): Promise<BankHookInfo | null> {
  try {
    const res = await merchantApiFetch('/api/gateway/bank-hook');
    if (!res.ok) return null;
    return (await res.json()) as BankHookInfo;
  } catch {
    return null;
  }
}

export async function rotatePersonalBankHook(): Promise<BankHookInfo | null> {
  try {
    const res = await merchantApiFetch('/api/gateway/bank-hook/rotate', { method: 'POST' });
    if (!res.ok) return null;
    return (await res.json()) as BankHookInfo;
  } catch {
    return null;
  }
}

export async function togglePersonalBankHook(enabled: boolean): Promise<BankHookInfo | null> {
  try {
    const res = await merchantApiFetch('/api/gateway/bank-hook/toggle', {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    });
    if (!res.ok) return null;
    return (await res.json()) as BankHookInfo;
  } catch {
    return null;
  }
}

