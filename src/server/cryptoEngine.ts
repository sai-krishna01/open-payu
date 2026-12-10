import crypto from 'node:crypto';
import {
  detectCardNetwork,
  extractBin,
  lookupBinIssuer,
  luhnCheck,
  maskPan,
  sanitizeDigits,
  validateCvc,
  validateExpiry,
} from '../lib/paymentEngine.ts';
import type { CardNetwork } from '../types/gateway.ts';

export function signWebhookPayload(payload: string, timestampSec: number, secret: string): string {
  const signedBody = `${timestampSec}.${payload}`;
  const digest = crypto.createHmac('sha256', secret).update(signedBody).digest('hex');
  return `sha256=${digest}`;
}

export function verifyWebhookSignature(
  payload: string,
  timestampSec: number,
  providedSignature: string,
  secret: string
): boolean {
  if (!providedSignature || !providedSignature.startsWith('sha256=')) {
    return false;
  }
  const expected = signWebhookPayload(payload, timestampSec, secret);
  const a = Buffer.from(providedSignature, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export interface ReceiptProofFields {
  sessionId: string;
  receiptId: string;
  confirmationId: string;
  orderId: string;
  amount: number;
  currency: string;
  utr: string;
  verifiedAt: string;
}

function canonicalReceiptString(fields: ReceiptProofFields): string {
  return [
    'aegispay-receipt-v1',
    fields.sessionId,
    fields.receiptId,
    fields.confirmationId,
    fields.orderId,
    Math.round(Number(fields.amount) * 100),
    fields.currency,
    fields.utr,
    fields.verifiedAt,
  ].join('|');
}

/**
 * Produces an opaque, tamper-proof HMAC-SHA256 gateway confirmation digest for a confirmed receipt.
 * Safe to share publicly with buyers and websites — reveals zero secret material.
 */
export function signReceiptConfirmationProof(fields: ReceiptProofFields, secret: string): string {
  const digest = crypto
    .createHmac('sha256', secret)
    .update(canonicalReceiptString(fields))
    .digest('hex');
  return `apv1_${digest}`;
}

export function verifyReceiptConfirmationProof(
  fields: ReceiptProofFields,
  providedProof: string,
  secret: string
): boolean {
  if (!providedProof || !providedProof.startsWith('apv1_')) {
    return false;
  }
  const expected = signReceiptConfirmationProof(fields, secret);
  const a = Buffer.from(providedProof, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}


export interface TokenizedCardResult {
  tokenId: string;
  maskedPan: string;
  last4: string;
  bin: string;
  network: CardNetwork;
  issuerBank: string;
  cardType: 'CREDIT' | 'DEBIT';
  country: string;
  instrumentSummary: string;
}

export function tokenizeCardServerSide(input: {
  cardNumber: string;
  expMonth: number;
  expYear: number;
  cvc: string;
}): { ok: true; data: TokenizedCardResult } | { ok: false; error: string } {
  const digits = sanitizeDigits(input.cardNumber);
  if (!luhnCheck(digits)) {
    return { ok: false, error: 'Card number failed Luhn checksum validation.' };
  }
  const network = detectCardNetwork(digits);
  if (!validateExpiry(input.expMonth, input.expYear)) {
    return { ok: false, error: 'Card expiration date is invalid or expired.' };
  }
  if (!validateCvc(input.cvc, network)) {
    return {
      ok: false,
      error: network === 'AMEX' ? 'Amex cards require a 4-digit security code.' : 'Invalid 3-4 digit CVC.',
    };
  }

  const bin = extractBin(digits);
  const last4 = digits.slice(-4);
  const issuer = lookupBinIssuer(bin);
  // Raw PAN and CVC are never stored — only an opaque server-generated vault token
  const tokenId = `tok_card_${crypto.randomBytes(8).toString('hex')}`;
  const maskedPan = maskPan(digits);

  return {
    ok: true,
    data: {
      tokenId,
      maskedPan,
      last4,
      bin,
      network,
      issuerBank: issuer.bank,
      cardType: issuer.cardType,
      country: issuer.country,
      instrumentSummary: `${network} •••• ${last4} (${issuer.bank})`,
    },
  };
}

interface Pending3dsChallenge {
  otp: string;
  attempts: number;
  expiresAt: number;
  orderId: string;
}

const activeChallenges = new Map<string, Pending3dsChallenge>();

export function create3dsChallenge(orderId: string): {
  challengeId: string;
  expiresAt: number;
  demoOtp: string;
} {
  const challengeId = `3ds_${crypto.randomBytes(8).toString('hex')}`;
  // Deterministic sandbox OTP "123456" for predictable testing and user convenience
  const otp = '123456';
  const expiresAt = Date.now() + 5 * 60_000;
  activeChallenges.set(challengeId, { otp, attempts: 0, expiresAt, orderId });

  // Clean up stale entries
  if (activeChallenges.size > 200) {
    const now = Date.now();
    for (const [key, value] of activeChallenges.entries()) {
      if (value.expiresAt < now) activeChallenges.delete(key);
    }
  }

  return { challengeId, expiresAt, demoOtp: otp };
}

export function verify3dsChallenge(
  challengeId: string,
  submittedOtp: string
): { verified: boolean; authCode?: string; error?: string } {
  const entry = activeChallenges.get(challengeId);
  if (!entry) {
    return { verified: false, error: '3-D Secure session not found or already completed.' };
  }
  if (Date.now() > entry.expiresAt) {
    activeChallenges.delete(challengeId);
    return { verified: false, error: '3-D Secure challenge expired.' };
  }
  entry.attempts += 1;
  if (entry.attempts > 3) {
    activeChallenges.delete(challengeId);
    return { verified: false, error: 'Maximum 3DS verification attempts exceeded.' };
  }

  const cleanOtp = String(submittedOtp || '').trim();
  const expectedBuf = Buffer.from(entry.otp, 'utf8');
  const providedBuf = Buffer.from(cleanOtp, 'utf8');
  const match = expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf);

  if (!match) {
    return {
      verified: false,
      error: `Invalid OTP code. ${3 - entry.attempts} attempt(s) remaining.`,
    };
  }

  activeChallenges.delete(challengeId);
  const authCode = `AUTH${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
  return { verified: true, authCode };
}
