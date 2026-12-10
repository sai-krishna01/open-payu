import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateUtr } from '../lib/paymentEngine.ts';
import type { Currency } from '../types/gateway.ts';

export type ServerSessionStatus =
  | 'OPEN'
  | 'PENDING_VERIFICATION'
  | 'CONFIRMED'
  | 'REFUNDED'
  | 'REJECTED'
  | 'EXPIRED';

export type VerificationSource =
  | 'NONE'
  | 'BANK_ALERT_MATCH'
  | 'BANK_ALERT_ORDER_MATCH'
  | 'BANK_ALERT_AMOUNT_MATCH'
  | 'MERCHANT_MANUAL'
  | 'SANDBOX_AUTO_CAPTURE';

export interface ServerCheckoutSession {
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
  webhookUrl: string;
  autoCaptureOnUtr?: boolean;
  status: ServerSessionStatus;
  submittedUtr: string;
  submittedRail: 'UPI' | 'BANK_TRANSFER' | 'CARD' | '';
  payerVpa: string;
  verifiedBy: VerificationSource;
  verifiedAt: string;
  receiptId: string;
  confirmationId: string;
  matchedAlertId: string;
  refundId: string;
  refundAmount: number;
  refundReason: string;
  refundedAt: string;
  webhookDeliveryStatus: 'NONE' | 'DELIVERED' | 'FAILED' | 'SKIPPED';
  webhookHttpCode: number;
  createdAt: string;
  expiresAt: string;
  updatedAt: string;
}

export interface BankCreditAlert {
  id: string;
  amount: number;
  currency: Currency;
  utr: string;
  orderIdHint: string;
  senderHint: string;
  rawSummary: string;
  matchedSessionId: string;
  receivedAt: string;
}

export interface ParsedBankAlert {
  amount: number;
  currency: Currency;
  utr: string;
  orderIdHint: string;
  senderHint: string;
}

export type SessionUpdateListener = (session: ServerCheckoutSession) => void;

/**
 * Parses real bank credit SMS / email notifications (HDFC, SBI, ICICI, Axis,
 * Kotak, GPay/PhonePe/Paytm Business, IMPS, NEFT, Wire) into structured
 * { amount, currency, utr, orderIdHint }.
 * Rejects debit alerts so outgoing transfers can never confirm an incoming order.
 */
export function parseBankCreditNotification(rawText: string): ParsedBankAlert | null {
  const text = String(rawText || '').trim();
  if (!text || text.length > 2000) return null;

  // Reject OTP / balance-only / debit alerts so non-credit messages can never confirm an order
  const looksLikeOtpOrBalanceOnly =
    /\b(otp|one\s*time\s*password|verification\s*code|avl\.?\s*bal|available\s*balance|closing\s*balance|statement\s*ready)\b/i.test(
      text
    );
  const looksLikeCredit =
    /\b(credited|received|deposited|cr\b|paid\s+you|has\s+paid|sent\s+you|payment\s+of|transfer\s+received|money\s+received|received\s+from|settled)\b/i.test(
      text
    );
  const looksLikeDebit = /\b(debited|spent|withdrawn|dr\b|paid\s+to|sent\s+to|transferred\s+to)\b/i.test(
    text
  );
  if (looksLikeDebit && !looksLikeCredit) {
    return null;
  }
  if (!looksLikeCredit) {
    return null;
  }
  if (looksLikeOtpOrBalanceOnly && !/\b(credited|received|paid\s+you|sent\s+you)\b/i.test(text)) {
    return null;
  }

  // Detect currency & amount (e.g. Rs. 1,499.00, INR 1499, ₹2,500, Rs499/-, USD 49.99, $49.99, €29.00)
  let currency: Currency = 'INR';
  if (/\bUSD\b|\$/i.test(text)) currency = 'USD';
  else if (/\bEUR\b|€/i.test(text)) currency = 'EUR';

  const amountPatterns = [
    /(?:rs\.?|inr|₹|usd|\$|eur|€)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:\/-|inr|rs\.?|usd|eur)\b/i,
    /(?:amt|amount)\s*(?:credited|received)?\s*[:\-]?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  ];

  let amount = 0;
  for (const regex of amountPatterns) {
    const match = text.match(regex);
    if (match && match[1]) {
      const parsed = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 10_000_000) {
        amount = Math.round(parsed * 100) / 100;
        break;
      }
    }
  }
  if (amount <= 0) return null;

  // Extract optional Order ID hint (e.g. ORD_94821, INV_12345, SHOP-2026-01)
  const orderMatch = text.match(/\b((?:ORD|INV|ORDER|CART|SHOP)[_-][a-zA-Z0-9_-]{3,40})\b/i);
  const orderIdHint = orderMatch ? orderMatch[1].toUpperCase() : '';

  // Extract 12-22 char UTR / RRN / Ref No / IMPS / NEFT / Transaction ID reference
  const utrPatterns = [
    /(?:utr(?:\s*no\.?)?|rrn(?:\s*no\.?)?|upi\s*ref(?:\s*no\.?)?|ref(?:\.?\s*no\.?|\s*id|\s*#)?|txn(?:\s*id|\s*ref)?|transaction\s*id|imps(?:\s*ref(?:\s*no\.?)?)?|neft(?:\s*ref(?:\s*no\.?)?)?)\s*[:#\-/]?\s*([a-zA-Z0-9]{12,22})\b/i,
    /\bupi\/(?:cr|p2a|p2m|p2p)?\/?([0-9]{12})\b/i,
  ];

  let utr = '';
  for (const regex of utrPatterns) {
    const match = text.match(regex);
    if (match && match[1] && validateUtr(match[1])) {
      utr = match[1].toUpperCase();
      break;
    }
  }

  // Fallback: standalone 12-digit numeric RRN (skipping masked/explicit account numbers)
  if (!utr) {
    const cleaned = text.replace(/(?:a\/c|acct|account)\s*(?:no\.?)?\s*[:#\-]?\s*[xX*]*\d+/gi, ' ');
    const fallbackMatch = cleaned.match(/\b([0-9]{12})\b/);
    if (fallbackMatch && fallbackMatch[1] && validateUtr(fallbackMatch[1])) {
      utr = fallbackMatch[1].toUpperCase();
    }
  }

  // Optional sender hint (e.g. "from vikram@okaxis", "from Rahul on Google Pay", "by VPA ...")
  const senderMatch = text.match(/(?:from|by)\s+([a-zA-Z0-9._@ -]{2,48})/i);
  const senderHint = senderMatch ? senderMatch[1].trim().slice(0, 48) : 'Verified Bank Credit';

  // If no 12-digit UTR was included (common in GPay/PhonePe/Paytm/BHIM push notifications),
  // accept either an explicit orderIdHint OR a genuine payment-app/bank credit notification.
  if (!utr) {
    if (orderIdHint) {
      utr = `BNK${crypto
        .createHash('sha256')
        .update(`${currency}|${amount}|${orderIdHint}`)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase()}`;
    } else {
      const looksLikePaymentAppOrBankPush =
        /\b(google\s*pay|gpay|phonepe|paytm|bharatpe|bhim|upi|bank|a\/c|account|imps|neft|rtgs|paid\s+you|sent\s+you|received\s+from|from\s+[a-z0-9._@-]{2,})\b/i.test(
          text
        );
      if (!looksLikePaymentAppOrBankPush) return null;
      utr = `NTF${crypto
        .createHash('sha256')
        .update(`${currency}|${amount}|${text.toLowerCase()}`)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase()}`;
    }
  }

  return {
    amount,
    currency,
    utr,
    orderIdHint,
    senderHint,
  };
}

/**
 * Extracts raw bank SMS / UPI push notification text from ANY common phone forwarder
 * payload format: raw text/plain string, JSON objects (`rawText`, `message`, `msg`,
 * `text`, `body`, `content`, `sms`, `notification`, `title` + `text`/`body`),
 * form-urlencoded bodies, or URL query parameters (`?text=...`, `?msg=...`).
 */
export function extractNotificationText(
  body: unknown,
  query?: Record<string, unknown>
): string {
  if (typeof body === 'string' && body.trim()) {
    return body.trim().slice(0, 2000);
  }

  const pickFirstString = (obj: Record<string, unknown> | null | undefined): string => {
    if (!obj || typeof obj !== 'object') return '';
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    const keys = [
      'rawText',
      'message',
      'msg',
      'text',
      'body',
      'content',
      'sms',
      'notification',
      'alert',
      'payload',
      'bigText',
    ];
    for (const key of keys) {
      const val = obj[key];
      if (typeof val === 'string' && val.trim()) {
        const trimmed = val.trim();
        if (title && !trimmed.toLowerCase().includes(title.toLowerCase())) {
          return `${title} ${trimmed}`.slice(0, 2000);
        }
        return trimmed.slice(0, 2000);
      }
    }
    if (title) return title.slice(0, 2000);
    return '';
  };

  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const fromBody = pickFirstString(body as Record<string, unknown>);
    if (fromBody) return fromBody;
  }

  if (query && typeof query === 'object') {
    const fromQuery = pickFirstString(query);
    if (fromQuery) return fromQuery;
  }

  return '';
}

export function isAmountMatch(expected: number, actual: number): boolean {
  return Math.abs(Math.round(expected * 100) - Math.round(actual * 100)) <= 1;
}

export function isSafeHttpReturnUrl(urlStr: string): boolean {
  if (!urlStr) return true;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

interface PersistedGatewayDb {
  sessions: ServerCheckoutSession[];
  bankAlerts: BankCreditAlert[];
}

export class PaymentVerificationStore {
  private sessions = new Map<string, ServerCheckoutSession>();
  private bankAlerts = new Map<string, BankCreditAlert>();
  private usedUtrs = new Map<string, string>(); // UTR -> sessionId (anti-replay)
  private listeners = new Map<string, Set<SessionUpdateListener>>();
  private globalListeners = new Set<SessionUpdateListener>();
  private readonly persistPath: string | null;

  constructor(persistPath: string | null = null) {
    this.persistPath = persistPath;
    this.loadFromDisk();
  }

  subscribeSession(sessionId: string, listener: SessionUpdateListener): () => void {
    let set = this.listeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.listeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(sessionId);
      }
    };
  }

  subscribeAllSessions(listener: SessionUpdateListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  private notifySession(session: ServerCheckoutSession): void {
    const set = this.listeners.get(session.id);
    if (set && set.size > 0) {
      for (const listener of set) {
        try {
          listener(session);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
    if (this.globalListeners.size > 0) {
      for (const listener of this.globalListeners) {
        try {
          listener(session);
        } catch {
          // Isolate subscriber errors
        }
      }
    }
  }

  private loadFromDisk(): void {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = fs.readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedGatewayDb>;
      if (Array.isArray(parsed.sessions)) {
        for (const s of parsed.sessions) {
          const normalized: ServerCheckoutSession = {
            ...s,
            receiptId: s.receiptId || '',
            confirmationId: s.confirmationId || '',
            refundId: s.refundId || '',
            refundAmount: Number(s.refundAmount) || 0,
            refundReason: s.refundReason || '',
            refundedAt: s.refundedAt || '',
          };
          if (normalized.status === 'CONFIRMED' || normalized.status === 'REFUNDED') {
            this.assignConfirmationIdentifiers(normalized);
          }
          this.sessions.set(normalized.id, normalized);
          if (normalized.submittedUtr && normalized.status !== 'REJECTED' && normalized.status !== 'EXPIRED') {
            this.usedUtrs.set(normalized.submittedUtr.toUpperCase(), normalized.id);
          }
        }
      }
      if (Array.isArray(parsed.bankAlerts)) {
        for (const a of parsed.bankAlerts) {
          this.bankAlerts.set(a.id, {
            ...a,
            orderIdHint: a.orderIdHint || '',
          });
        }
      }
    } catch {
      // Ignore corrupt or missing local persistence file; start clean
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    try {
      const dir = path.dirname(this.persistPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const payload: PersistedGatewayDb = {
        sessions: Array.from(this.sessions.values()).slice(-200),
        bankAlerts: Array.from(this.bankAlerts.values()).slice(-200),
      };
      const tmp = `${this.persistPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Non-fatal persistence error
    }
  }

  private isSessionActive(session: ServerCheckoutSession): boolean {
    if (session.status !== 'OPEN' && session.status !== 'PENDING_VERIFICATION') {
      return false;
    }
    if (Date.now() > Date.parse(session.expiresAt)) {
      if (session.status === 'OPEN') {
        session.status = 'EXPIRED';
        session.updatedAt = new Date().toISOString();
      }
      return false;
    }
    return true;
  }

  private assignConfirmationIdentifiers(session: ServerCheckoutSession): void {
    if (!session.receiptId) {
      const hash = crypto
        .createHash('sha256')
        .update(`${session.id}|${session.orderId}|receipt`)
        .digest('hex')
        .slice(0, 10)
        .toUpperCase();
      session.receiptId = `RCPT-${hash}`;
    }
    if (!session.confirmationId) {
      const hash = crypto
        .createHash('sha256')
        .update(`${session.id}|${session.orderId}|confirm`)
        .digest('hex')
        .slice(0, 12)
        .toUpperCase();
      session.confirmationId = `CNF_${hash}`;
    }
  }

  /**
   * Attempts strict anti-crossing 3-tier automatic matching of an unmatched bank credit alert:
   * 1) Exact UTR + Exact Amount + Currency (highest priority)
   * 2) Unique active Order ID hint + Exact Amount + Currency (even if buyer did not type UTR)
   * 3) Single unambiguous active session (across BOTH OPEN & PENDING_VERIFICATION) matching
   *    Exact Amount + Currency (+ merchant VPA scope when provided) — never guesses or crosses sessions.
   */
  private matchAlertToSession(
    alert: BankCreditAlert,
    allowedMerchantVpa?: string
  ): ServerCheckoutSession | null {
    if (alert.matchedSessionId) {
      return this.sessions.get(alert.matchedSessionId) || null;
    }

    const activeSessions = Array.from(this.sessions.values()).filter((s) =>
      this.isSessionActive(s)
    );
    if (activeSessions.length === 0) return null;

    const nowIso = new Date().toISOString();
    const vpaScope = (allowedMerchantVpa || '').trim().toLowerCase();

    const isPushWithoutUtr = alert.utr.startsWith('NTF');

    const applyMatch = (
      session: ServerCheckoutSession,
      source: 'BANK_ALERT_MATCH' | 'BANK_ALERT_ORDER_MATCH' | 'BANK_ALERT_AMOUNT_MATCH'
    ): ServerCheckoutSession | null => {
      // Prevent UTR replay or cross-session theft
      const existingOwner = this.usedUtrs.get(alert.utr);
      if (existingOwner && existingOwner !== session.id) {
        return null;
      }
      if (
        !isPushWithoutUtr &&
        session.submittedUtr &&
        session.submittedUtr.toUpperCase() !== alert.utr.toUpperCase()
      ) {
        return null;
      }
      // Preserve buyer's real 12-digit UTR if already submitted; otherwise record bank/notification ref
      session.submittedUtr = session.submittedUtr || alert.utr;
      session.submittedRail = session.submittedRail || 'UPI';
      session.status = 'CONFIRMED';
      session.verifiedBy = source;
      session.verifiedAt = session.verifiedAt || nowIso;
      session.matchedAlertId = alert.id;
      this.assignConfirmationIdentifiers(session);
      session.updatedAt = nowIso;
      this.usedUtrs.set(alert.utr, session.id);
      if (session.submittedUtr) {
        this.usedUtrs.set(session.submittedUtr.toUpperCase(), session.id);
      }
      alert.matchedSessionId = session.id;
      return session;
    };

    // Tier 1: Exact UTR + exact amount + currency
    if (!isPushWithoutUtr) {
      const utrMatch = activeSessions.find(
        (s) =>
          s.submittedUtr &&
          s.submittedUtr.toUpperCase() === alert.utr &&
          s.currency === alert.currency &&
          isAmountMatch(s.amount, alert.amount)
      );
      if (utrMatch) {
        return applyMatch(utrMatch, 'BANK_ALERT_MATCH');
      }
    }

    // Ensure alert UTR isn't already bound to a different session before Order/Amount matching
    const ownerOfAlertUtr = this.usedUtrs.get(alert.utr);
    if (ownerOfAlertUtr) {
      return null;
    }

    // Tier 2: Unique Order ID hint + exact amount + currency (even if buyer hasn't entered UTR yet)
    if (alert.orderIdHint) {
      const orderMatches = activeSessions.filter(
        (s) =>
          s.orderId.toUpperCase() === alert.orderIdHint.toUpperCase() &&
          s.currency === alert.currency &&
          isAmountMatch(s.amount, alert.amount) &&
          (isPushWithoutUtr || !s.submittedUtr || s.submittedUtr.toUpperCase() === alert.utr)
      );
      if (orderMatches.length === 1) {
        return applyMatch(orderMatches[0], 'BANK_ALERT_ORDER_MATCH');
      }
      // If multiple active sessions share the exact same orderId, refuse to guess to prevent crossing
      if (orderMatches.length > 1) {
        return null;
      }
    }

    // Tier 3: Unambiguous exact amount + currency match scoped to merchant's own VPA.
    // Must check ALL active sessions (OPEN and PENDING_VERIFICATION) sharing this amount so a
    // pending buyer's bank credit can NEVER cross-confirm a different OPEN buyer's session.
    const sameAmountPool = activeSessions.filter(
      (s) =>
        s.currency === alert.currency &&
        isAmountMatch(s.amount, alert.amount) &&
        (!vpaScope || !s.merchantVpa || s.merchantVpa.trim().toLowerCase() === vpaScope)
    );
    if (
      sameAmountPool.length === 1 &&
      (!sameAmountPool[0].submittedUtr || isPushWithoutUtr)
    ) {
      return applyMatch(sameAmountPool[0], 'BANK_ALERT_AMOUNT_MATCH');
    }

    return null;
  }

  createSession(input: {
    orderId: string;
    amount: number;
    currency: Currency;
    description: string;
    merchantName: string;
    merchantSupportEmail?: string;
    accentColor?: string;
    merchantVpa: string;
    payoutAccountName?: string;
    payoutBankName?: string;
    payoutAccountNumber?: string;
    payoutIfscOrSwift?: string;
    customerName?: string;
    customerEmail?: string;
    returnUrl?: string;
    webhookUrl?: string;
    autoCaptureOnUtr?: boolean;
    ttlMinutes?: number;
  }): ServerCheckoutSession {
    const now = new Date();
    const ttl = Math.max(5, Math.min(1440, Number(input.ttlMinutes) || 30));
    const expires = new Date(now.getTime() + ttl * 60_000);
    const id = `cs_${crypto.randomBytes(9).toString('hex')}`;

    const session: ServerCheckoutSession = {
      id,
      orderId: String(input.orderId || `ORD_${id.slice(3, 9).toUpperCase()}`)
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 64),
      amount: Math.round(Math.max(1, Math.min(10_000_000, Number(input.amount))) * 100) / 100,
      currency: input.currency === 'USD' || input.currency === 'EUR' ? input.currency : 'INR',
      description: String(input.description || 'Payment').trim().slice(0, 120),
      merchantName: String(input.merchantName || 'AegisPay Merchant').trim().slice(0, 80),
      merchantSupportEmail: String(input.merchantSupportEmail || '').trim().slice(0, 120),
      accentColor: /^#[0-9a-fA-F]{6}$/.test(String(input.accentColor || ''))
        ? String(input.accentColor)
        : '#1D4ED8',
      merchantVpa: String(input.merchantVpa || '').trim().slice(0, 100),
      payoutAccountName: String(input.payoutAccountName || '').trim().slice(0, 100),
      payoutBankName: String(input.payoutBankName || '').trim().slice(0, 100),
      payoutAccountNumber: String(input.payoutAccountNumber || '').trim().slice(0, 40),
      payoutIfscOrSwift: String(input.payoutIfscOrSwift || '').trim().toUpperCase().slice(0, 32),
      customerName: String(input.customerName || '').trim().slice(0, 80),
      customerEmail: String(input.customerEmail || '').trim().slice(0, 120),
      returnUrl: isSafeHttpReturnUrl(String(input.returnUrl || '').trim())
        ? String(input.returnUrl || '').trim().slice(0, 300)
        : '',
      webhookUrl: String(input.webhookUrl || '').trim().slice(0, 300),
      autoCaptureOnUtr: Boolean(input.autoCaptureOnUtr),
      status: 'OPEN',
      submittedUtr: '',
      submittedRail: '',
      payerVpa: '',
      verifiedBy: 'NONE',
      verifiedAt: '',
      receiptId: '',
      confirmationId: '',
      matchedAlertId: '',
      refundId: '',
      refundAmount: 0,
      refundReason: '',
      refundedAt: '',
      webhookDeliveryStatus: 'NONE',
      webhookHttpCode: 0,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      updatedAt: now.toISOString(),
    };

    this.sessions.set(session.id, session);
    this.saveToDisk();
    this.notifySession(session);
    return session;
  }

  getSession(sessionId: string): ServerCheckoutSession | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    if (s.status === 'OPEN' && Date.now() > Date.parse(s.expiresAt)) {
      s.status = 'EXPIRED';
      s.updatedAt = new Date().toISOString();
      this.saveToDisk();
      this.notifySession(s);
    }
    return s;
  }

  listSessions(limit = 50): ServerCheckoutSession[] {
    const all = Array.from(this.sessions.values()).map((s) => this.getSession(s.id) || s);
    return all
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(1, Math.min(200, limit)));
  }

  listBankAlerts(limit = 50): BankCreditAlert[] {
    return Array.from(this.bankAlerts.values())
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
      .slice(0, Math.max(1, Math.min(200, limit)));
  }

  /**
   * Authoritative lookup by sessionId, orderId, receiptId, confirmationId, refundId, or UTR.
   */
  findSessionByQuery(rawQuery: string): ServerCheckoutSession | null {
    const q = String(rawQuery || '').trim();
    if (!q || q.length > 100) return null;
    const direct = this.getSession(q);
    if (direct) return direct;

    const upper = q.toUpperCase();
    const all = this.listSessions(200);
    for (const s of all) {
      if (
        s.id.toUpperCase() === upper ||
        s.orderId.toUpperCase() === upper ||
        (s.receiptId && s.receiptId.toUpperCase() === upper) ||
        (s.confirmationId && s.confirmationId.toUpperCase() === upper) ||
        (s.refundId && s.refundId.toUpperCase() === upper) ||
        (s.submittedUtr && s.submittedUtr.toUpperCase() === upper)
      ) {
        return s;
      }
    }
    return null;
  }

  /**
   * Allows a buyer on ANY device to confirm they have paid WITHOUT needing to manually type a UTR.
   * - If an optional UTR is provided, delegates to strict UTR validation & anti-replay locking.
   * - Checks if an unmatched real bank/UPI credit alert already arrived for this exact session/amount.
   * - If merchant enabled Auto-Capture mode, immediately auto-captures with a unique gateway ref (CAP...).
   * - Otherwise moves session to PENDING_VERIFICATION and alerts the Merchant Console in real time.
   */
  claimPayment(
    sessionId: string,
    input: {
      rail?: 'UPI' | 'BANK_TRANSFER';
      utr?: string;
      payerVpa?: string;
      customerName?: string;
      customerEmail?: string;
    } = {}
  ): {
    ok: boolean;
    statusCode: number;
    error?: string;
    session?: ServerCheckoutSession;
    autoConfirmed?: boolean;
  } {
    const cleanUtr = String(input.utr || '').trim().toUpperCase();
    if (cleanUtr) {
      return this.submitCustomerUtr(sessionId, {
        utr: cleanUtr,
        rail: input.rail === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'UPI',
        payerVpa: input.payerVpa,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
      });
    }

    const session = this.getSession(sessionId);
    if (!session) {
      return { ok: false, statusCode: 404, error: 'Payment session not found.' };
    }
    if (session.status === 'EXPIRED') {
      return { ok: false, statusCode: 410, error: 'Payment session has expired.' };
    }
    if (session.status === 'CONFIRMED' || session.status === 'REFUNDED') {
      return { ok: true, statusCode: 200, session, autoConfirmed: false };
    }
    if (session.status === 'REJECTED') {
      return { ok: false, statusCode: 409, error: 'This payment session was rejected.' };
    }

    const nowIso = new Date().toISOString();
    session.submittedRail = input.rail === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'UPI';
    if (input.payerVpa) session.payerVpa = String(input.payerVpa).trim().slice(0, 100);
    if (input.customerName) session.customerName = String(input.customerName).trim().slice(0, 80);
    if (input.customerEmail) session.customerEmail = String(input.customerEmail).trim().slice(0, 120);

    // 1. Re-check all unmatched real bank/UPI credit alerts immediately
    const unmatchedAlerts = Array.from(this.bankAlerts.values())
      .filter((a) => !a.matchedSessionId)
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    for (const alert of unmatchedAlerts) {
      const matched = this.matchAlertToSession(alert, session.merchantVpa);
      if (matched && matched.id === session.id) {
        this.saveToDisk();
        this.notifySession(session);
        return { ok: true, statusCode: 200, session, autoConfirmed: true };
      }
    }

    // 2. If Auto-Capture mode is enabled, auto-capture immediately without requiring a manual UTR
    if (session.autoCaptureOnUtr) {
      const autoRef = `CAP${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      session.submittedUtr = session.submittedUtr || autoRef;
      session.status = 'CONFIRMED';
      session.verifiedBy = 'SANDBOX_AUTO_CAPTURE';
      session.verifiedAt = nowIso;
      this.assignConfirmationIdentifiers(session);
      this.usedUtrs.set(session.submittedUtr, session.id);
      session.updatedAt = nowIso;
      this.saveToDisk();
      this.notifySession(session);
      return { ok: true, statusCode: 200, session, autoConfirmed: true };
    }

    // 3. Otherwise mark PENDING_VERIFICATION so Merchant Console receives an instant live alert
    session.status = 'PENDING_VERIFICATION';
    session.updatedAt = nowIso;
    this.saveToDisk();
    this.notifySession(session);
    return { ok: true, statusCode: 200, session, autoConfirmed: false };
  }

  /**
   * Customer submits their 12-22 char bank UTR / RRN reference on a live session.
   * Enforces anti-replay UTR uniqueness and auto-confirms if a matching verified
   * bank credit alert has already been received (or when merchant enabled sandbox auto-capture).
   */
  submitCustomerUtr(
    sessionId: string,
    input: {
      utr: string;
      rail: 'UPI' | 'BANK_TRANSFER';
      payerVpa?: string;
      customerName?: string;
      customerEmail?: string;
    }
  ): {
    ok: boolean;
    statusCode: number;
    error?: string;
    session?: ServerCheckoutSession;
    autoConfirmed?: boolean;
  } {
    const session = this.getSession(sessionId);
    if (!session) {
      return { ok: false, statusCode: 404, error: 'Payment session not found.' };
    }
    if (session.status === 'EXPIRED') {
      return { ok: false, statusCode: 410, error: 'Payment session has expired.' };
    }
    if (session.status === 'CONFIRMED' || session.status === 'REFUNDED') {
      return { ok: true, statusCode: 200, session, autoConfirmed: false };
    }
    if (session.status === 'REJECTED') {
      return { ok: false, statusCode: 409, error: 'This payment session was rejected.' };
    }

    const cleanUtr = String(input.utr || '').trim().toUpperCase();
    if (!validateUtr(cleanUtr)) {
      return {
        ok: false,
        statusCode: 400,
        error: 'Enter a valid 12 to 22 character Bank UTR / RRN reference.',
      };
    }

    // Anti-replay check: reject if this UTR was already used on a different session
    const existingOwner = this.usedUtrs.get(cleanUtr);
    if (existingOwner && existingOwner !== session.id) {
      return {
        ok: false,
        statusCode: 409,
        error: 'This Bank UTR has already been used for another payment order.',
      };
    }

    const nowIso = new Date().toISOString();
    session.submittedUtr = cleanUtr;
    session.submittedRail = input.rail;
    if (input.payerVpa) session.payerVpa = String(input.payerVpa).trim().slice(0, 100);
    if (input.customerName) session.customerName = String(input.customerName).trim().slice(0, 80);
    if (input.customerEmail) session.customerEmail = String(input.customerEmail).trim().slice(0, 120);

    this.usedUtrs.set(cleanUtr, session.id);

    // 1. Check if a verified bank credit alert already arrived with matching UTR OR Order ID + exact amount
    const matchingAlert = Array.from(this.bankAlerts.values()).find((a) => {
      if (a.matchedSessionId) return false;
      if (a.currency !== session.currency || !isAmountMatch(session.amount, a.amount)) return false;
      const alertUtrOwner = this.usedUtrs.get(a.utr);
      if (alertUtrOwner && alertUtrOwner !== session.id) return false;
      return (
        a.utr === cleanUtr ||
        (Boolean(a.orderIdHint) && a.orderIdHint.toUpperCase() === session.orderId.toUpperCase())
      );
    });

    let autoConfirmed = false;
    if (matchingAlert) {
      session.status = 'CONFIRMED';
      session.verifiedBy =
        matchingAlert.utr === cleanUtr ? 'BANK_ALERT_MATCH' : 'BANK_ALERT_ORDER_MATCH';
      session.verifiedAt = nowIso;
      session.matchedAlertId = matchingAlert.id;
      this.assignConfirmationIdentifiers(session);
      matchingAlert.matchedSessionId = session.id;
      this.usedUtrs.set(matchingAlert.utr, session.id);
      autoConfirmed = true;
    } else if (session.autoCaptureOnUtr) {
      // Explicit merchant sandbox auto-capture mode
      session.status = 'CONFIRMED';
      session.verifiedBy = 'SANDBOX_AUTO_CAPTURE';
      session.verifiedAt = nowIso;
      this.assignConfirmationIdentifiers(session);
      autoConfirmed = true;
    } else {
      session.status = 'PENDING_VERIFICATION';
    }

    session.updatedAt = nowIso;
    this.saveToDisk();
    this.notifySession(session);
    return { ok: true, statusCode: 200, session, autoConfirmed };
  }

  /**
   * Ingests a real Bank SMS / Email credit alert (via Tasker, MacroDroid, SMS Forwarder,
   * Gmail Apps Script, or webhook bridge). Automatically confirms matching sessions via
   * UTR, Order ID, or unambiguous exact amount match.
   */
  ingestBankAlert(input: {
    rawText?: string;
    amount?: number;
    currency?: Currency;
    utr?: string;
    orderId?: string;
    senderHint?: string;
    allowedMerchantVpa?: string;
  }): {
    ok: boolean;
    statusCode: number;
    error?: string;
    alert?: BankCreditAlert;
    confirmedSession?: ServerCheckoutSession | null;
  } {
    let parsed: ParsedBankAlert | null = null;
    if (typeof input.rawText === 'string' && input.rawText.trim()) {
      parsed = parseBankCreditNotification(input.rawText);
    } else if (typeof input.utr === 'string' && Number(input.amount) > 0) {
      const cleanUtr = input.utr.trim().toUpperCase();
      if (validateUtr(cleanUtr)) {
        parsed = {
          amount: Math.round(Number(input.amount) * 100) / 100,
          currency:
            input.currency === 'USD' || input.currency === 'EUR' ? input.currency : 'INR',
          utr: cleanUtr,
          orderIdHint:
            typeof input.orderId === 'string' ? input.orderId.trim().toUpperCase().slice(0, 64) : '',
          senderHint: String(input.senderHint || 'Bank Bridge').trim().slice(0, 48),
        };
      }
    }

    if (!parsed) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Could not extract a valid credit amount and 12-digit UTR (or Order ID) from this bank notification.',
      };
    }

    if (input.orderId && !parsed.orderIdHint) {
      parsed.orderIdHint = String(input.orderId).trim().toUpperCase().slice(0, 64);
    }

    // Deduplicate identical alert UTRs, but still retry matching if the previous alert wasn't matched yet
    const existingAlert = Array.from(this.bankAlerts.values()).find((a) => a.utr === parsed!.utr);
    if (existingAlert) {
      if (!existingAlert.matchedSessionId) {
        if (parsed.orderIdHint && !existingAlert.orderIdHint) {
          existingAlert.orderIdHint = parsed.orderIdHint;
        }
        const newlyMatched = this.matchAlertToSession(existingAlert, input.allowedMerchantVpa);
        if (newlyMatched) {
          this.saveToDisk();
          this.notifySession(newlyMatched);
          return {
            ok: true,
            statusCode: 200,
            alert: existingAlert,
            confirmedSession: newlyMatched,
          };
        }
      }
      const matched = existingAlert.matchedSessionId
        ? this.getSession(existingAlert.matchedSessionId)
        : null;
      return { ok: true, statusCode: 200, alert: existingAlert, confirmedSession: matched };
    }

    const nowIso = new Date().toISOString();
    const alert: BankCreditAlert = {
      id: `bnk_${crypto.randomBytes(6).toString('hex')}`,
      amount: parsed.amount,
      currency: parsed.currency,
      utr: parsed.utr,
      orderIdHint: parsed.orderIdHint,
      senderHint: parsed.senderHint,
      rawSummary: String(input.rawText || `${parsed.currency} ${parsed.amount} · UTR ${parsed.utr}`)
        .trim()
        .slice(0, 220),
      matchedSessionId: '',
      receivedAt: nowIso,
    };

    const confirmedSession = this.matchAlertToSession(alert, input.allowedMerchantVpa);

    this.bankAlerts.set(alert.id, alert);
    this.saveToDisk();
    if (confirmedSession) {
      this.notifySession(confirmedSession);
    }
    return { ok: true, statusCode: 200, alert, confirmedSession };
  }

  confirmSessionManually(
    sessionId: string,
    utrOverride?: string
  ): { ok: boolean; statusCode: number; error?: string; session?: ServerCheckoutSession } {
    const session = this.getSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'Session not found.' };
    if (session.status === 'CONFIRMED') return { ok: true, statusCode: 200, session };
    if (session.status === 'REFUNDED' || session.status === 'REJECTED' || session.status === 'EXPIRED') {
      return { ok: false, statusCode: 409, error: `Cannot confirm a ${session.status} session.` };
    }

    const candidateUtr = String(utrOverride || session.submittedUtr || '')
      .trim()
      .toUpperCase();
    if (candidateUtr && !validateUtr(candidateUtr)) {
      return { ok: false, statusCode: 400, error: 'UTR must be 12 to 22 alphanumeric characters.' };
    }
    if (candidateUtr) {
      const existingOwner = this.usedUtrs.get(candidateUtr);
      if (existingOwner && existingOwner !== session.id) {
        return { ok: false, statusCode: 409, error: 'UTR already belongs to another session.' };
      }
      session.submittedUtr = candidateUtr;
      this.usedUtrs.set(candidateUtr, session.id);
    }

    const nowIso = new Date().toISOString();
    session.status = 'CONFIRMED';
    session.verifiedBy = 'MERCHANT_MANUAL';
    session.verifiedAt = nowIso;
    this.assignConfirmationIdentifiers(session);
    session.updatedAt = nowIso;
    this.saveToDisk();
    this.notifySession(session);
    return { ok: true, statusCode: 200, session };
  }

  rejectSessionManually(
    sessionId: string
  ): { ok: boolean; statusCode: number; error?: string; session?: ServerCheckoutSession } {
    const session = this.getSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'Session not found.' };
    if (session.status === 'CONFIRMED' || session.status === 'REFUNDED') {
      return { ok: false, statusCode: 409, error: 'Confirmed or refunded payments cannot be rejected.' };
    }

    if (session.submittedUtr && this.usedUtrs.get(session.submittedUtr) === session.id) {
      this.usedUtrs.delete(session.submittedUtr);
    }

    session.status = 'REJECTED';
    session.updatedAt = new Date().toISOString();
    this.saveToDisk();
    this.notifySession(session);
    return { ok: true, statusCode: 200, session };
  }

  /**
   * Issues an authoritative server-side refund for a CONFIRMED payment session.
   * Persists to disk and notifies both buyer receipt streams and Merchant Console SSE.
   */
  refundSession(
    sessionId: string,
    input: { amount?: number; reason?: string } = {}
  ): { ok: boolean; statusCode: number; error?: string; session?: ServerCheckoutSession } {
    const session = this.getSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'Session not found.' };
    if (session.status === 'REFUNDED') {
      return { ok: false, statusCode: 409, error: 'This payment has already been refunded.' };
    }
    if (session.status !== 'CONFIRMED') {
      return {
        ok: false,
        statusCode: 409,
        error: `Only CONFIRMED payments can be refunded (current status: ${session.status}).`,
      };
    }

    const requestedAmount =
      input.amount !== undefined && Number.isFinite(Number(input.amount))
        ? Math.round(Number(input.amount) * 100) / 100
        : session.amount;
    if (requestedAmount <= 0 || requestedAmount > session.amount) {
      return {
        ok: false,
        statusCode: 400,
        error: `Refund amount must be between 0.01 and ${session.amount}.`,
      };
    }

    const nowIso = new Date().toISOString();
    const reason =
      String(input.reason || 'Merchant issued full refund').trim().slice(0, 160) ||
      'Merchant issued full refund';

    session.status = 'REFUNDED';
    session.refundId = `RFD_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    session.refundAmount = requestedAmount;
    session.refundReason = reason;
    session.refundedAt = nowIso;
    session.updatedAt = nowIso;
    this.saveToDisk();
    this.notifySession(session);
    return { ok: true, statusCode: 200, session };
  }

  recordWebhookOutcome(
    sessionId: string,
    status: 'DELIVERED' | 'FAILED' | 'SKIPPED',
    httpCode: number
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    session.webhookDeliveryStatus = status;
    session.webhookHttpCode = httpCode;
    session.updatedAt = new Date().toISOString();
    this.saveToDisk();
    this.notifySession(session);
  }
}
