import assert from 'node:assert/strict';
import test from 'node:test';
import type { LiveServerSessionSummary } from './consoleApi';
import { mapServerSessionToTransaction, mergeServerSessionsIntoLedger } from './sessionLedger';
import type { TransactionRecord } from '../types/gateway';

const baseSession: LiveServerSessionSummary = {
  id: 'cs_abcdef1234567890',
  orderId: 'ORD_LIVE_1',
  amount: 499,
  currency: 'INR',
  description: 'Pro Plan',
  merchantName: 'AegisPay Commerce',
  merchantSupportEmail: 'support@aegispay.example',
  accentColor: '#1D4ED8',
  merchantVpa: 'aegispay.merchant@okaxis',
  payoutAccountName: 'AegisPay Pvt Ltd',
  payoutBankName: 'HDFC Bank',
  payoutAccountNumber: '50200048291041',
  payoutIfscOrSwift: 'HDFC0000240',
  customerName: 'Riya Kapoor',
  customerEmail: 'riya@example.com',
  returnUrl: '',
  status: 'CONFIRMED',
  submittedUtr: '434299887766',
  submittedRail: 'UPI',
  verifiedBy: 'BANK_ALERT_MATCH',
  verifiedAt: '2026-12-09T10:05:00.000Z',
  createdAt: '2026-12-09T10:00:00.000Z',
  expiresAt: '2026-12-09T10:30:00.000Z',
  checkoutUrl: 'http://localhost:3000/?session=cs_abcdef1234567890',
};

test('mapServerSessionToTransaction maps CONFIRMED bank-alert session to CAPTURED ledger record', () => {
  const tx = mapServerSessionToTransaction(baseSession, 'merchant_1');
  assert.equal(tx.id, baseSession.id);
  assert.equal(tx.orderId, 'ORD_LIVE_1');
  assert.equal(tx.status, 'CAPTURED');
  assert.equal(tx.method, 'UPI');
  assert.equal(tx.utr, '434299887766');
  assert.equal(tx.amount, 499);
  assert.match(tx.riskReasons[0], /Bank Credit Alert/i);
});

test('mergeServerSessionsIntoLedger prioritizes server status over local duplicates and skips unsubmitted OPEN sessions', () => {
  const localDuplicate: TransactionRecord = {
    id: 'cs_abcdef1234567890',
    ownerId: 'merchant_1',
    orderId: 'ORD_LIVE_1',
    amount: 499,
    currency: 'INR',
    method: 'UPI',
    status: 'INITIATED',
    customerName: 'Riya Kapoor',
    customerEmail: 'riya@example.com',
    instrumentSummary: 'UPI QR',
    tokenId: 'cs_abcdef1234567890',
    utr: '434299887766',
    riskScore: 8,
    riskDecision: 'ALLOW',
    riskReasons: ['Pending'],
    deviceFingerprint: 'fp_1',
    threeDsStatus: 'NOT_REQUIRED',
    webhookStatus: 'PENDING',
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T10:00:00.000Z',
  };

  const openAbandoned: LiveServerSessionSummary = {
    ...baseSession,
    id: 'cs_openonly12345678',
    orderId: 'ORD_OPEN_ABANDONED',
    status: 'OPEN',
    submittedUtr: '',
  };

  const merged = mergeServerSessionsIntoLedger(
    [localDuplicate],
    [baseSession, openAbandoned],
    'merchant_1'
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'cs_abcdef1234567890');
  assert.equal(merged[0].status, 'CAPTURED');
});

test('mergeServerSessionsIntoLedger preserves REFUNDED status and refund details for live sessions', () => {
  const refundedSession: LiveServerSessionSummary = {
    ...baseSession,
    id: 'cs_refunded12345678',
    orderId: 'ORD_REFUNDED_1',
    status: 'REFUNDED',
    refundId: 'RFD_AABBCC112233',
    refundAmount: 499,
    refundReason: 'Order cancelled',
    refundedAt: '2026-12-09T11:00:00.000Z',
  };

  const merged = mergeServerSessionsIntoLedger([], [refundedSession], 'merchant_1');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'cs_refunded12345678');
  assert.equal(merged[0].status, 'REFUNDED');
  assert.match(merged[0].riskReasons[0], /RFD_AABBCC112233/);
  assert.match(merged[0].riskReasons[0], /Order cancelled/);
});

