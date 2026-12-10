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

test('parseBankCreditNotification parses GPay/PhonePe/Paytm alerts with orderId hints and skips account numbers', () => {
  const gpay = parseBankCreditNotification(
    'You received ₹899.00 in a/c 50200048291041 from buyer@okaxis via UPI Transaction ID 434288776655 for ORD_SHOP_88'
  );
  assert.ok(gpay);
  assert.equal(gpay.amount, 899);
  assert.equal(gpay.currency, 'INR');
  assert.equal(gpay.utr, '434288776655');
  assert.equal(gpay.orderIdHint, 'ORD_SHOP_88');
});

test('PaymentVerificationStore auto-completes OPEN session by Order ID + exact amount without buyer typing UTR', () => {
  const store = new PaymentVerificationStore(null);
  const session = store.createSession({
    orderId: 'ORD_NO_UTR_1',
    amount: 499,
    currency: 'INR',
    description: 'Shop Order',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });

  const events: string[] = [];
  const unsub = store.subscribeSession(session.id, (updated) => {
    events.push(`${updated.status}:${updated.verifiedBy}`);
  });

  const alertRes = store.ingestBankAlert({
    rawText: 'Rs. 499.00 credited to a/c XX2041 via UPI Ref No 434211112222 for ORD_NO_UTR_1',
  });
  unsub();

  assert.equal(alertRes.ok, true);
  assert.equal(alertRes.confirmedSession?.id, session.id);
  assert.equal(alertRes.confirmedSession?.status, 'CONFIRMED');
  assert.equal(alertRes.confirmedSession?.verifiedBy, 'BANK_ALERT_ORDER_MATCH');
  assert.equal(alertRes.confirmedSession?.submittedUtr, '434211112222');
  assert.deepEqual(events, ['CONFIRMED:BANK_ALERT_ORDER_MATCH']);
});

test('PaymentVerificationStore auto-completes single unambiguous OPEN session by exact amount and refuses ambiguous collisions', () => {
  const store = new PaymentVerificationStore(null);
  const sSingle = store.createSession({
    orderId: 'ORD_UNIQUE_AMT',
    amount: 1234,
    currency: 'INR',
    description: 'Unique Amount Order',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });

  const singleMatch = store.ingestBankAlert({
    rawText: 'Rs. 1,234.00 credited to a/c XX2041 via UPI Ref No 434233334444',
  });
  assert.equal(singleMatch.ok, true);
  assert.equal(singleMatch.confirmedSession?.id, sSingle.id);
  assert.equal(singleMatch.confirmedSession?.verifiedBy, 'BANK_ALERT_AMOUNT_MATCH');

  // Now create TWO open sessions with the exact same amount (500) -> must NOT guess
  const sDupA = store.createSession({
    orderId: 'ORD_DUP_A',
    amount: 500,
    currency: 'INR',
    description: 'Duplicate A',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });
  const sDupB = store.createSession({
    orderId: 'ORD_DUP_B',
    amount: 500,
    currency: 'INR',
    description: 'Duplicate B',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
  });

  const ambiguous = store.ingestBankAlert({
    rawText: 'Rs. 500.00 credited to a/c XX2041 via UPI Ref No 434255556666',
  });
  assert.equal(ambiguous.ok, true);
  assert.equal(ambiguous.confirmedSession, null);
  assert.equal(store.getSession(sDupA.id)?.status, 'OPEN');
  assert.equal(store.getSession(sDupB.id)?.status, 'OPEN');

  // Once buyer on sDupB submits UTR 434255556666, re-ingesting or submitting UTR immediately confirms sDupB!
  const subB = store.submitCustomerUtr(sDupB.id, { utr: '434255556666', rail: 'UPI' });
  assert.equal(subB.ok, true);
  assert.equal(subB.autoConfirmed, true);
  assert.equal(store.getSession(sDupB.id)?.status, 'CONFIRMED');
  assert.equal(store.getSession(sDupA.id)?.status, 'OPEN');
});

test('PaymentVerificationStore respects server-side autoCaptureOnUtr sandbox toggle', () => {
  const store = new PaymentVerificationStore(null);
  const sandboxSession = store.createSession({
    orderId: 'ORD_SANDBOX_1',
    amount: 299,
    currency: 'INR',
    description: 'Sandbox Order',
    merchantName: 'OpenStore',
    merchantVpa: 'openstore@okhdfcbank',
    autoCaptureOnUtr: true,
  });

  const res = store.submitCustomerUtr(sandboxSession.id, {
    utr: '434277778888',
    rail: 'UPI',
  });
  assert.equal(res.ok, true);
  assert.equal(res.autoConfirmed, true);
  assert.equal(res.session?.status, 'CONFIRMED');
  assert.equal(res.session?.verifiedBy, 'SANDBOX_AUTO_CAPTURE');
  assert.ok(res.session?.receiptId.startsWith('RCPT-'));
  assert.ok(res.session?.confirmationId.startsWith('CNF_'));
});

test('PaymentVerificationStore prevents crossing between PENDING_VERIFICATION and OPEN same-amount sessions and scopes by merchantVpa', () => {
  const store = new PaymentVerificationStore(null);

  // Buyer A submits a UTR (PENDING_VERIFICATION) for ₹750
  const sPending = store.createSession({
    orderId: 'ORD_CROSS_A',
    amount: 750,
    currency: 'INR',
    description: 'Order A',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
  });
  store.submitCustomerUtr(sPending.id, { utr: '434210001001', rail: 'UPI' });

  // Buyer B has an OPEN session for the same ₹750
  const sOpen = store.createSession({
    orderId: 'ORD_CROSS_B',
    amount: 750,
    currency: 'INR',
    description: 'Order B',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
  });

  // Unrelated UTR for ₹750 arrives without an orderId -> must NOT cross-confirm sOpen!
  const crossAttempt = store.ingestBankAlert({
    rawText: 'Rs. 750.00 credited to a/c XX2041 via UPI Ref No 434290009009',
    allowedMerchantVpa: 'host@okaxis',
  });
  assert.equal(crossAttempt.ok, true);
  assert.equal(crossAttempt.confirmedSession, null);
  assert.equal(store.getSession(sPending.id)?.status, 'PENDING_VERIFICATION');
  assert.equal(store.getSession(sOpen.id)?.status, 'OPEN');

  // Third-party merchant VPA session must NOT be auto-confirmed by host merchant's bank alert via amount match
  const sThirdParty = store.createSession({
    orderId: 'ORD_OTHER_VPA',
    amount: 999,
    currency: 'INR',
    description: 'External Merchant Order',
    merchantName: 'OtherShop',
    merchantVpa: 'othershop@okicici',
  });
  const hostBankSms = store.ingestBankAlert({
    rawText: 'Rs. 999.00 credited to a/c XX2041 via UPI Ref No 434280008008',
    allowedMerchantVpa: 'host@okaxis',
  });
  assert.equal(hostBankSms.ok, true);
  assert.equal(hostBankSms.confirmedSession, null);
  assert.equal(store.getSession(sThirdParty.id)?.status, 'OPEN');
});


