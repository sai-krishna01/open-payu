import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateUtr } from '../lib/paymentEngine';
import type { Currency } from '../types/gateway';

export type ServerSessionStatus =
  | 'OPEN'
  | 'PENDING_VERIFICATION'
  | 'CONFIRMED'
  | 'REJECTED'
  | 'EXPIRED';

export type VerificationSource = 'NONE' | 'BANK_ALERT_MATCH' | 'MERCHANT_MANUAL';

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
  status: ServerSessionStatus;
  submittedUtr: string;
  submittedRail: 'UPI' | 'BANK_TRANSFER' | 'CARD' | '';
  payerVpa: string;
  verifiedBy: VerificationSource;
  verifiedAt: string;
  matchedAlertId: string;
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
  senderHint: string;
  rawSummary: string;
  matchedSessionId: string;
  receivedAt: string;
}

export interface ParsedBankAlert {
  amount: number;
  currency: Currency;
  utr: string;
  senderHint: string;
}

/**
 * Parses real bank credit SMS / email notifications (HDFC, SBI, ICICI, Axis,
 * Kotak, GPay/PhonePe Business, IMPS, NEFT) into structured { amount, utr }.
 * Rejects debit alerts so outgoing transfers can never confirm an incoming order.
 */
export function parseBankCreditNotification(rawText: string): ParsedBankAlert | null {
  const text = String(rawText || '').trim();
  if (!text || text.length > 2000) return null;

  const lower = text.toLowerCase();

  // Reject debit / outgoing payment messages unless explicitly stating credited/received
  const looksLikeCredit =
    /\b(credited|received|deposited|cr\b|paid you|payment of)\b/i.test(text);
  const looksLikeDebit = /\b(debited|spent|withdrawn|dr\b|paid to)\b/i.test(text);
  if (looksLikeDebit && !looksLikeCredit) {
    return null;
  }
  if (!looksLikeCredit) {
    return null;
  }

  // Detect currency & amount (e.g. Rs. 1,499.00, INR 1499, ₹2,500, USD 49.99, $49.99, €29.00)
  let currency: Currency = 'INR';
  if (/\bUSD\b|\$/i.test(text)) currency = 'USD';
  else if (/\bEUR\b|€/i.test(text)) currency = 'EUR';

  const amountPatterns = [
    /(?:rs\.?|inr|₹|usd|\$|eur|€)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
    /([0-9][0-9,]*(?:\.[0-9]{1,2})?)\s*(?:inr|rs\.?|usd|eur)\b/i,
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

  // Extract 12-22 char UTR / RRN / Ref No / IMPS reference
  const utrPatterns = [
    /(?:utr|rrn|ref(?:\s*no\.?|\s*id|\s*#)?|upi\s*ref(?:\s*no\.?)?|txn\s*id|imps(?:\s*ref)?)\s*[:#\-/]?\s*([a-zA-Z0-9]{12,22})\b/i,
    /\bupi\/(?:cr|p2a|p2m)?\/?([0-9]{12})\b/i,
    /\b([0-9]{12})\b/,
  ];

  let utr = '';
  for (const regex of utrPatterns) {
    const match = text.match(regex);
    if (match && match[1] && validateUtr(match[1])) {
      utr = match[1].toUpperCase();
      break;
    }
  }
  if (!utr) return null;

  // Optional sender hint (e.g. "from vikram@okaxis" or "by VPA ...")
  const senderMatch = text.match(/(?:from|by)\s+([a-zA-Z0-9._@ -]{2,48})/i);
  const senderHint = senderMatch ? senderMatch[1].trim().slice(0, 48) : 'Verified Bank Credit';

  return {
    amount,
    currency,
    utr,
    senderHint,
  };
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
  private readonly persistPath: string | null;

  constructor(persistPath: string | null = null) {
    this.persistPath = persistPath;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = fs.readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedGatewayDb>;
      if (Array.isArray(parsed.sessions)) {
        for (const s of parsed.sessions) {
          this.sessions.set(s.id, s);
          if (s.submittedUtr && s.status !== 'REJECTED' && s.status !== 'EXPIRED') {
            this.usedUtrs.set(s.submittedUtr.toUpperCase(), s.id);
          }
        }
      }
      if (Array.isArray(parsed.bankAlerts)) {
        for (const a of parsed.bankAlerts) {
          this.bankAlerts.set(a.id, a);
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
      status: 'OPEN',
      submittedUtr: '',
      submittedRail: '',
      payerVpa: '',
      verifiedBy: 'NONE',
      verifiedAt: '',
      matchedAlertId: '',
      webhookDeliveryStatus: 'NONE',
      webhookHttpCode: 0,
      createdAt: now.toISOString(),
      expiresAt: expires.toISOString(),
      updatedAt: now.toISOString(),
    };

    this.sessions.set(session.id, session);
    this.saveToDisk();
    return session;
  }

  getSession(sessionId: string): ServerCheckoutSession | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    if (s.status === 'OPEN' && Date.now() > Date.parse(s.expiresAt)) {
      s.status = 'EXPIRED';
      s.updatedAt = new Date().toISOString();
      this.saveToDisk();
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
   * Customer submits their 12-22 char bank UTR / RRN reference on a live session.
   * Enforces anti-replay UTR uniqueness and auto-confirms if a matching verified
   * bank credit alert has already been received.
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
    if (session.status === 'CONFIRMED') {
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

    // Check if a verified bank credit alert already arrived with matching UTR AND exact amount
    const matchingAlert = Array.from(this.bankAlerts.values()).find(
      (a) =>
        !a.matchedSessionId &&
        a.utr === cleanUtr &&
        a.currency === session.currency &&
        isAmountMatch(session.amount, a.amount)
    );

    let autoConfirmed = false;
    if (matchingAlert) {
      session.status = 'CONFIRMED';
      session.verifiedBy = 'BANK_ALERT_MATCH';
      session.verifiedAt = nowIso;
      session.matchedAlertId = matchingAlert.id;
      matchingAlert.matchedSessionId = session.id;
      autoConfirmed = true;
    } else {
      session.status = 'PENDING_VERIFICATION';
    }

    session.updatedAt = nowIso;
    this.saveToDisk();
    return { ok: true, statusCode: 200, session, autoConfirmed };
  }

  /**
   * Ingests a real Bank SMS / Email credit alert (via Tasker, MacroDroid, SMS Forwarder,
   * Gmail Apps Script, or webhook bridge). Automatically confirms any pending session
   * matching BOTH the UTR and exact amount.
   */
  ingestBankAlert(input: {
    rawText?: string;
    amount?: number;
    currency?: Currency;
    utr?: string;
    senderHint?: string;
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
          senderHint: String(input.senderHint || 'Bank Bridge').trim().slice(0, 48),
        };
      }
    }

    if (!parsed) {
      return {
        ok: false,
        statusCode: 422,
        error:
          'Could not extract a valid credit amount and 12-digit UTR from this bank notification.',
      };
    }

    // Deduplicate identical alert UTRs
    const existingAlert = Array.from(this.bankAlerts.values()).find((a) => a.utr === parsed!.utr);
    if (existingAlert) {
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
      senderHint: parsed.senderHint,
      rawSummary: String(input.rawText || `${parsed.currency} ${parsed.amount} · UTR ${parsed.utr}`)
        .trim()
        .slice(0, 220),
      matchedSessionId: '',
      receivedAt: nowIso,
    };

    // Attempt automatic 2-way match against pending customer sessions
    let confirmedSession: ServerCheckoutSession | null = null;
    for (const session of this.sessions.values()) {
      if (
        session.status === 'PENDING_VERIFICATION' &&
        session.submittedUtr === alert.utr &&
        session.currency === alert.currency &&
        isAmountMatch(session.amount, alert.amount)
      ) {
        session.status = 'CONFIRMED';
        session.verifiedBy = 'BANK_ALERT_MATCH';
        session.verifiedAt = nowIso;
        session.matchedAlertId = alert.id;
        session.updatedAt = nowIso;
        alert.matchedSessionId = session.id;
        confirmedSession = session;
        break;
      }
    }

    this.bankAlerts.set(alert.id, alert);
    this.saveToDisk();
    return { ok: true, statusCode: 200, alert, confirmedSession };
  }

  confirmSessionManually(
    sessionId: string,
    utrOverride?: string
  ): { ok: boolean; statusCode: number; error?: string; session?: ServerCheckoutSession } {
    const session = this.getSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'Session not found.' };
    if (session.status === 'CONFIRMED') return { ok: true, statusCode: 200, session };
    if (session.status === 'REJECTED' || session.status === 'EXPIRED') {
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
    session.updatedAt = nowIso;
    this.saveToDisk();
    return { ok: true, statusCode: 200, session };
  }

  rejectSessionManually(
    sessionId: string
  ): { ok: boolean; statusCode: number; error?: string; session?: ServerCheckoutSession } {
    const session = this.getSession(sessionId);
    if (!session) return { ok: false, statusCode: 404, error: 'Session not found.' };
    if (session.status === 'CONFIRMED') {
      return { ok: false, statusCode: 409, error: 'Confirmed payments cannot be rejected.' };
    }

    if (session.submittedUtr && this.usedUtrs.get(session.submittedUtr) === session.id) {
      this.usedUtrs.delete(session.submittedUtr);
    }

    session.status = 'REJECTED';
    session.updatedAt = new Date().toISOString();
    this.saveToDisk();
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
  }
}
