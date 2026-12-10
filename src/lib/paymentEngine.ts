import type { CardNetwork, Currency, TransactionStatus } from '../types/gateway.ts';

export function sanitizeDigits(input: string): string {
  return input.replace(/\D/g, '');
}

export function luhnCheck(cardNumber: string): boolean {
  const digits = sanitizeDigits(cardNumber);
  if (digits.length < 13 || digits.length > 19) return false;

  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (shouldDouble) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

export function detectCardNetwork(cardNumber: string): CardNetwork {
  const digits = sanitizeDigits(cardNumber);
  if (!digits) return 'UNKNOWN';
  if (/^4/.test(digits)) return 'VISA';
  if (/^3[47]/.test(digits)) return 'AMEX';
  if (/^(60|6521|6522|81|82|508)/.test(digits)) return 'RUPAY';
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d{2}|27[01]\d|2720)/.test(digits)) return 'MASTERCARD';
  if (/^(6011|64[4-9]|65)/.test(digits)) return 'DISCOVER';
  return 'UNKNOWN';
}

export function validateExpiry(month: number, year: number, now: Date = new Date()): boolean {
  if (!Number.isInteger(month) || !Number.isInteger(year)) return false;
  if (month < 1 || month > 12) return false;
  const fullYear = year < 100 ? 2000 + year : year;
  if (fullYear < 2000 || fullYear > 2099) return false;
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  if (fullYear < currentYear) return false;
  if (fullYear === currentYear && month < currentMonth) return false;
  return true;
}

export function validateCvc(cvc: string, network: CardNetwork): boolean {
  const digits = sanitizeDigits(cvc);
  if (network === 'AMEX') return digits.length === 4;
  return digits.length === 3 || digits.length === 4;
}

export function formatCardDisplay(cardNumber: string): string {
  const digits = sanitizeDigits(cardNumber).slice(0, 19);
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

export function maskPan(cardNumber: string): string {
  const digits = sanitizeDigits(cardNumber);
  if (digits.length < 4) return '••••';
  return `•••• •••• •••• ${digits.slice(-4)}`;
}

export function extractBin(cardNumber: string): string {
  return sanitizeDigits(cardNumber).slice(0, 6);
}

export function lookupBinIssuer(bin: string): {
  bank: string;
  cardType: 'CREDIT' | 'DEBIT';
  country: string;
} {
  const clean = sanitizeDigits(bin).slice(0, 6);
  if (clean.startsWith('4242')) return { bank: 'HDFC Corporate Issuing', cardType: 'CREDIT', country: 'IN' };
  if (clean.startsWith('4111')) return { bank: 'Chase Sapphire Network', cardType: 'CREDIT', country: 'US' };
  if (clean.startsWith('5555')) return { bank: 'ICICI Coral Banking', cardType: 'CREDIT', country: 'IN' };
  if (clean.startsWith('6070') || clean.startsWith('6521')) return { bank: 'SBI RuPay Platinum', cardType: 'DEBIT', country: 'IN' };
  if (clean.startsWith('3782')) return { bank: 'American Express Global', cardType: 'CREDIT', country: 'US' };
  if (clean.startsWith('4000')) return { bank: 'High-Risk Prepaid Bin', cardType: 'DEBIT', country: 'XX' };
  return { bank: 'International Issuing Bank', cardType: 'CREDIT', country: 'GLOBAL' };
}

export function buildUpiIntentUri(params: {
  vpa: string;
  merchantName: string;
  amount: number;
  orderId: string;
  currency?: string;
}): string {
  const safeVpa = params.vpa.trim();
  const safeName = params.merchantName.trim().slice(0, 50);
  const safeOrder = params.orderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 35);
  const formattedAmt = Math.max(1, Number(params.amount)).toFixed(2);
  const query = new URLSearchParams({
    pa: safeVpa,
    pn: safeName,
    tr: safeOrder,
    tn: `Order ${safeOrder}`,
    am: formattedAmt,
    cu: params.currency || 'INR',
  });
  return `upi://pay?${query.toString().replace(/\+/g, '%20')}`;
}

export function validateUtr(utr: string): boolean {
  const trimmed = utr.trim();
  return /^[a-zA-Z0-9]{12,22}$/.test(trimmed);
}

/**
 * Extracts a valid 12-22 character Bank UTR / RRN reference from either a direct
 * reference string or a pasted UPI/Bank SMS confirmation message.
 */
export function extractUtrFromText(input: string): string {
  const trimmed = String(input || '').trim();
  if (!trimmed) return '';
  if (validateUtr(trimmed)) return trimmed.toUpperCase();

  const labeledPatterns = [
    /(?:utr(?:\s*no\.?)?|rrn(?:\s*no\.?)?|upi\s*ref(?:\s*no\.?)?|ref(?:\.?\s*no\.?|\s*id|\s*#)?|txn(?:\s*id|\s*ref)?|transaction\s*id|imps(?:\s*ref(?:\s*no\.?)?)?|neft(?:\s*ref(?:\s*no\.?)?)?)\s*[:#\-/]?\s*([a-zA-Z0-9]{12,22})\b/i,
    /\bupi\/(?:cr|p2a|p2m|p2p)?\/?([0-9]{12})\b/i,
  ];
  for (const regex of labeledPatterns) {
    const match = trimmed.match(regex);
    if (match && match[1] && validateUtr(match[1])) {
      return match[1].toUpperCase();
    }
  }

  const withoutAccounts = trimmed.replace(
    /(?:a\/c|acct|account)\s*(?:no\.?)?\s*[:#\-]?\s*[xX*]*\d+/gi,
    ' '
  );
  const digitsMatch = withoutAccounts.match(/\b([0-9]{12})\b/);
  if (digitsMatch && digitsMatch[1] && validateUtr(digitsMatch[1])) {
    return digitsMatch[1].toUpperCase();
  }

  return trimmed.toUpperCase();
}

const ALLOWED_TRANSITIONS: Record<TransactionStatus, TransactionStatus[]> = {
  INITIATED: ['PENDING_3DS', 'CAPTURED', 'FAILED', 'BLOCKED', 'EXPIRED'],
  PENDING_3DS: ['CAPTURED', 'FAILED', 'EXPIRED'],
  CAPTURED: ['REFUNDED'],
  FAILED: [],
  BLOCKED: [],
  REFUNDED: [],
  EXPIRED: [],
};

export function canTransitionStatus(from: TransactionStatus, to: TransactionStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function isTerminalStatus(status: TransactionStatus): boolean {
  return ALLOWED_TRANSITIONS[status].length === 0;
}

export function formatCurrency(amount: number, currency: Currency): string {
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function generateOrderId(prefix = 'ORD'): string {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const rand = Math.random().toString(36).toUpperCase().slice(2, 6);
  return `${prefix}_${stamp}${rand}`;
}

export interface PaymentLinkPayload {
  orderId: string;
  amount: number;
  currency: Currency;
  description: string;
  customerName: string;
  customerEmail: string;
}

export function buildPaymentLinkUrl(origin: string, payload: PaymentLinkPayload): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const params = new URLSearchParams({
    checkout: '1',
    ord: payload.orderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64),
    amt: String(Math.max(1, Math.min(10_000_000, Number(payload.amount) || 1))),
    cur: payload.currency,
    desc: payload.description.trim().slice(0, 120),
  });
  if (payload.customerName.trim()) {
    params.set('name', payload.customerName.trim().slice(0, 80));
  }
  if (payload.customerEmail.trim()) {
    params.set('email', payload.customerEmail.trim().slice(0, 120));
  }
  return `${cleanOrigin}/?${params.toString()}`;
}

export function parsePaymentLinkParams(search: string): PaymentLinkPayload | null {
  const params = new URLSearchParams(search);
  if (params.get('checkout') !== '1') return null;

  const rawCur = params.get('cur');
  const currency: Currency = rawCur === 'USD' || rawCur === 'EUR' ? rawCur : 'INR';
  const rawAmt = Number(params.get('amt'));
  const amount = Number.isFinite(rawAmt) && rawAmt > 0 && rawAmt <= 10_000_000 ? rawAmt : 499;
  const rawOrd = (params.get('ord') || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

  return {
    orderId: rawOrd || generateOrderId('LNK'),
    amount,
    currency,
    description: (params.get('desc') || 'Direct Merchant Payment').trim().slice(0, 120),
    customerName: (params.get('name') || '').trim().slice(0, 80),
    customerEmail: (params.get('email') || '').trim().slice(0, 120),
  };
}

