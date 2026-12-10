import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBankCreditNotification,
  PaymentVerificationStore,
} from './paymentVerificationEngine';

test('parseBankCreditNotification parses Indian UPI & IMPS bank credit alerts and rejects debits', () => {
  const hdfc = parseBankCreditNotification(
    'Rs. 1,499.00 credited to a/c XX2041 on 09-12-26 via UPI Ref No 434298765432 from ananya@okaxis'
  );
  assert.ok(hdfc);
  assert.equal(hdfc.amount, 1499);
  assert.equal(hdfc.currency, 'INR');
  assert.equal(hdfc.utr, '434298765432');

  const sbi = parseBankCreditNotification(
    'Dear Customer, INR 2500.50 credited to your A/c by UPI/CR/434211223344.'
  );
  assert.ok(sbi);
  assert.equal(sbi.amount, 2500.5);
  assert.equal(sbi.utr, '434211223344');

  const debit = parseBankCreditNotification(
    'Rs. 1,499.00 debited from a/c XX2041 via UPI Ref No 434298765432'
  );
  assert.equal(debit, null);
});

test('PaymentVerificationStore auto-confirms when bank alert arrives after customer UTR submission', () => {
  const store = new PaymentVerificationStore(null);
  const session = store.createSession({
    orderId: 'ORD_AUTO_1',
    amount: 1499,
    currency: 'INR',
    description: 'Annual License',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });

  const submit = store.submitCustomerUtr(session.id, {
    utr: '434255667788',
    rail: 'UPI',
    payerVpa: 'buyer@okaxis',
  });
  assert.equal(submit.ok, true);
  assert.equal(submit.session?.status, 'PENDING_VERIFICATION');
  assert.equal(submit.autoConfirmed, false);

  // Wrong amount alert must NOT confirm the session
  const wrongAmt = store.ingestBankAlert({
    rawText: 'Rs. 100.00 credited via UPI Ref No 434255667789',
  });
  assert.equal(wrongAmt.ok, true);
  assert.equal(wrongAmt.confirmedSession, null);
  assert.equal(store.getSession(session.id)?.status, 'PENDING_VERIFICATION');

  // Exact matching UTR + exact amount confirms automatically
  const realAlert = store.ingestBankAlert({
    rawText: 'Rs. 1,499.00 credited to a/c XX2041 via UPI Ref No 434255667788',
  });
  assert.equal(realAlert.ok, true);
  assert.equal(realAlert.confirmedSession?.id, session.id);
  assert.equal(store.getSession(session.id)?.status, 'CONFIRMED');
  assert.equal(store.getSession(session.id)?.verifiedBy, 'BANK_ALERT_MATCH');
});

test('PaymentVerificationStore auto-confirms when bank alert arrives BEFORE customer UTR and blocks UTR replay', () => {
  const store = new PaymentVerificationStore(null);

  // Bank SMS arrives first
  const alertRes = store.ingestBankAlert({
    rawText: 'INR 799.00 credited via UPI UTR 434299001122',
  });
  assert.equal(alertRes.ok, true);
  assert.equal(alertRes.confirmedSession, null);

  // Customer submits the matching UTR on Order 1 -> instant confirmation
  const s1 = store.createSession({
    orderId: 'ORD_EARLY_1',
    amount: 799,
    currency: 'INR',
    description: 'Starter Pack',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });
  const sub1 = store.submitCustomerUtr(s1.id, {
    utr: '434299001122',
    rail: 'UPI',
  });
  assert.equal(sub1.ok, true);
  assert.equal(sub1.autoConfirmed, true);
  assert.equal(sub1.session?.status, 'CONFIRMED');

  // Attacker tries to reuse the same UTR on Order 2 -> rejected with 409 Conflict
  const s2 = store.createSession({
    orderId: 'ORD_REPLAY_2',
    amount: 799,
    currency: 'INR',
    description: 'Replay Attempt',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });
  const replay = store.submitCustomerUtr(s2.id, {
    utr: '434299001122',
    rail: 'UPI',
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.statusCode, 409);
});

test('PaymentVerificationStore supports manual confirm/reject and locks confirmed terminal state', () => {
  const store = new PaymentVerificationStore(null);
  const s1 = store.createSession({
    orderId: 'ORD_MAN_1',
    amount: 2500,
    currency: 'INR',
    description: 'Manual Check',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });

  const confirmed = store.confirmSessionManually(s1.id, '434277889900');
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.session?.status, 'CONFIRMED');
  assert.equal(confirmed.session?.verifiedBy, 'MERCHANT_MANUAL');

  // Cannot reject once confirmed
  const badReject = store.rejectSessionManually(s1.id);
  assert.equal(badReject.ok, false);
  assert.equal(badReject.statusCode, 409);
});
