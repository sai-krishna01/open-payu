import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractNotificationText,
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

test('parseBankCreditNotification parses GPay/PhonePe/Paytm push notifications without UTR and rejects OTP/balance alerts', () => {
  const gpayPush = parseBankCreditNotification('You received ₹649 from Rahul on Google Pay');
  assert.ok(gpayPush);
  assert.equal(gpayPush.amount, 649);
  assert.equal(gpayPush.currency, 'INR');
  assert.ok(gpayPush.utr.startsWith('NTF'));

  const phonePePush = parseBankCreditNotification(
    'Payment of Rs. 1,499 received from Vikram via PhonePe'
  );
  assert.ok(phonePePush);
  assert.equal(phonePePush.amount, 1499);
  assert.ok(phonePePush.utr.startsWith('NTF'));

  const otpMsg = parseBankCreditNotification('Your OTP is 482910 for Rs. 649 transaction');
  assert.equal(otpMsg, null);

  const balanceOnly = parseBankCreditNotification('Available balance in your bank a/c is Rs. 649.00');
  assert.equal(balanceOnly, null);
});

test('PaymentVerificationStore auto-confirms single unambiguous OPEN and PENDING_VERIFICATION sessions from GPay/PhonePe push without UTR and emits global merchant events', () => {
  const store = new PaymentVerificationStore(null);
  const globalEvents: string[] = [];
  const unsub = store.subscribeAllSessions((s) => {
    globalEvents.push(`${s.orderId}:${s.status}`);
  });

  // Case 1: OPEN session auto-confirmed by GPay push (no UTR)
  const sOpen = store.createSession({
    orderId: 'ORD_GPAY_OPEN',
    amount: 649,
    currency: 'INR',
    description: 'Headphones',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
  });
  const pushOpen = store.ingestBankAlert({
    rawText: 'You received ₹649 from Rahul on Google Pay',
    allowedMerchantVpa: 'host@okaxis',
  });
  assert.equal(pushOpen.ok, true);
  assert.equal(pushOpen.confirmedSession?.id, sOpen.id);
  assert.equal(pushOpen.confirmedSession?.status, 'CONFIRMED');
  assert.ok(pushOpen.confirmedSession?.receiptId.startsWith('RCPT-'));

  // Case 2: Buyer already typed 12-digit UTR (PENDING_VERIFICATION), then PhonePe push (no UTR) arrives
  // -> auto-confirms while PRESERVING the buyer's real 12-digit UTR!
  const sPending = store.createSession({
    orderId: 'ORD_PHONEPE_PENDING',
    amount: 849,
    currency: 'INR',
    description: 'Speaker',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
  });
  store.submitCustomerUtr(sPending.id, { utr: '434266778899', rail: 'UPI' });
  const pushPending = store.ingestBankAlert({
    rawText: 'Payment of Rs. 849 received from Priya via PhonePe',
    allowedMerchantVpa: 'host@okaxis',
  });
  unsub();

  assert.equal(pushPending.ok, true);
  assert.equal(pushPending.confirmedSession?.id, sPending.id);
  assert.equal(pushPending.confirmedSession?.status, 'CONFIRMED');
  assert.equal(pushPending.confirmedSession?.submittedUtr, '434266778899');
  assert.ok(globalEvents.includes('ORD_GPAY_OPEN:CONFIRMED'));
  assert.ok(globalEvents.includes('ORD_PHONEPE_PENDING:PENDING_VERIFICATION'));
  assert.ok(globalEvents.includes('ORD_PHONEPE_PENDING:CONFIRMED'));
});

test('extractNotificationText handles JSON, form-urlencoded, raw text, title+text, and query params', () => {
  assert.equal(
    extractNotificationText('You received Rs 499 from Amit on Google Pay'),
    'You received Rs 499 from Amit on Google Pay'
  );
  assert.equal(
    extractNotificationText({ msg: 'Rs. 1,299 credited to a/c XX2041 via UPI' }),
    'Rs. 1,299 credited to a/c XX2041 via UPI'
  );
  assert.equal(
    extractNotificationText({ title: 'Google Pay', text: 'You received ₹350 from Riya' }),
    'Google Pay You received ₹350 from Riya'
  );
  assert.equal(
    extractNotificationText({}, { text: 'Payment of Rs. 250 received from Karan via PhonePe' }),
    'Payment of Rs. 250 received from Karan via PhonePe'
  );
});

test('claimPayment works WITHOUT manual UTR in both MANUAL_REVIEW and AUTO_CAPTURE modes', () => {
  const store = new PaymentVerificationStore(null);

  // 1. MANUAL_REVIEW: buyer clicks "I've Paid" without UTR -> PENDING_VERIFICATION, then bank push auto-confirms
  const sManual = store.createSession({
    orderId: 'ORD_CLAIM_MANUAL',
    amount: 555,
    currency: 'INR',
    description: 'Order 1',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
    autoCaptureOnUtr: false,
  });
  const claimManual = store.claimPayment(sManual.id, { rail: 'UPI', customerName: 'Kiran' });
  assert.equal(claimManual.ok, true);
  assert.equal(claimManual.autoConfirmed, false);
  assert.equal(claimManual.session?.status, 'PENDING_VERIFICATION');
  assert.equal(claimManual.session?.submittedUtr, '');

  const push = store.ingestBankAlert({
    rawText: 'You received Rs 555 from Kiran on Google Pay',
    allowedMerchantVpa: 'host@okaxis',
  });
  assert.equal(push.ok, true);
  assert.equal(push.confirmedSession?.id, sManual.id);
  assert.equal(store.getSession(sManual.id)?.status, 'CONFIRMED');

  // 2. AUTO_CAPTURE: buyer clicks "I've Paid" without UTR -> immediately auto-captured with CAP... ref + receipt
  const sAuto = store.createSession({
    orderId: 'ORD_CLAIM_AUTO',
    amount: 299,
    currency: 'INR',
    description: 'Express Order',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
    autoCaptureOnUtr: true,
  });
  const claimAuto = store.claimPayment(sAuto.id, { rail: 'UPI' });
  assert.equal(claimAuto.ok, true);
  assert.equal(claimAuto.autoConfirmed, true);
  assert.equal(claimAuto.session?.status, 'CONFIRMED');
  assert.ok(claimAuto.session?.submittedUtr.startsWith('CAP'));
  assert.ok(claimAuto.session?.receiptId.startsWith('RCPT-'));
  assert.ok(claimAuto.session?.confirmationId.startsWith('CNF_'));
});

test('refundSession transitions CONFIRMED to REFUNDED, blocks invalid states, and findSessionByQuery resolves all IDs', () => {
  const store = new PaymentVerificationStore(null);
  const s = store.createSession({
    orderId: 'ORD_REFUND_TEST',
    amount: 999,
    currency: 'INR',
    description: 'Refundable Item',
    merchantName: 'HostStore',
    merchantVpa: 'host@okaxis',
    autoCaptureOnUtr: true,
  });

  // Cannot refund OPEN session
  const premature = store.refundSession(s.id, { reason: 'Too early' });
  assert.equal(premature.ok, false);
  assert.equal(premature.statusCode, 409);

  // Auto-capture payment first
  const claimed = store.claimPayment(s.id, { rail: 'UPI' });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.session?.status, 'CONFIRMED');
  const receiptId = claimed.session!.receiptId;

  // Lookup by orderId, sessionId, and receiptId
  assert.equal(store.findSessionByQuery('ord_refund_test')?.id, s.id);
  assert.equal(store.findSessionByQuery(receiptId)?.id, s.id);
  assert.equal(store.findSessionByQuery(s.id)?.id, s.id);

  // Issue refund
  const refunded = store.refundSession(s.id, { reason: 'Customer cancelled order' });
  assert.equal(refunded.ok, true);
  assert.equal(refunded.session?.status, 'REFUNDED');
  assert.ok(refunded.session?.refundId.startsWith('RFD_'));
  assert.equal(refunded.session?.refundAmount, 999);
  assert.equal(refunded.session?.refundReason, 'Customer cancelled order');

  // Lookup by refundId works too
  assert.equal(store.findSessionByQuery(refunded.session!.refundId)?.status, 'REFUNDED');

  // Double refund blocked with 409
  const dupRefund = store.refundSession(s.id, { reason: 'Duplicate' });
  assert.equal(dupRefund.ok, false);
  assert.equal(dupRefund.statusCode, 409);
});



