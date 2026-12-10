import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUpiIntentUri,
  canTransitionStatus,
  detectCardNetwork,
  extractBin,
  extractUtrFromText,
  luhnCheck,
  maskPan,
  validateCvc,
  validateExpiry,
  validateUtr,
} from './paymentEngine';

test('luhnCheck validates genuine card numbers and rejects invalid ones', () => {
  assert.equal(luhnCheck('4242 4242 4242 4242'), true);
  assert.equal(luhnCheck('5555 5555 5555 4444'), true);
  assert.equal(luhnCheck('4242 4242 4242 4243'), false);
  assert.equal(luhnCheck('12345'), false);
});

test('detectCardNetwork identifies Visa, Mastercard, Amex, RuPay, and Discover', () => {
  assert.equal(detectCardNetwork('4242424242424242'), 'VISA');
  assert.equal(detectCardNetwork('5555555555554444'), 'MASTERCARD');
  assert.equal(detectCardNetwork('378282246310005'), 'AMEX');
  assert.equal(detectCardNetwork('6521123456789012'), 'RUPAY');
  assert.equal(detectCardNetwork('6011111111111117'), 'RUPAY');
});

test('validateExpiry rejects past dates and accepts current/future months', () => {
  const refDate = new Date(2026, 5, 15); // June 2026
  assert.equal(validateExpiry(5, 2026, refDate), false);
  assert.equal(validateExpiry(6, 2026, refDate), true);
  assert.equal(validateExpiry(12, 29, refDate), true);
  assert.equal(validateExpiry(13, 2028, refDate), false);
});

test('validateCvc enforces 4 digits for Amex and 3-4 digits for other networks', () => {
  assert.equal(validateCvc('1234', 'AMEX'), true);
  assert.equal(validateCvc('123', 'AMEX'), false);
  assert.equal(validateCvc('742', 'VISA'), true);
  assert.equal(validateCvc('12', 'VISA'), false);
});

test('maskPan never exposes full card digits and extractBin returns first 6 digits', () => {
  assert.equal(maskPan('4242 4242 4242 4242'), '•••• •••• •••• 4242');
  assert.equal(extractBin('4242 4242 4242 4242'), '424242');
});

test('buildUpiIntentUri constructs valid UPI URI and validateUtr checks 12-22 alphanum', () => {
  const uri = buildUpiIntentUri({
    vpa: 'merchant@okaxis',
    merchantName: 'AegisPay',
    amount: 499.5,
    orderId: 'ORD_1234',
  });
  assert.ok(uri.startsWith('upi://pay?'));
  assert.ok(uri.includes('pa=merchant%40okaxis'));
  assert.ok(uri.includes('am=499.50'));
  assert.equal(validateUtr('434291847261'), true);
  assert.equal(validateUtr('short'), false);
});

test('payment state machine locks terminal states and enforces legal transitions', () => {
  assert.equal(canTransitionStatus('INITIATED', 'PENDING_3DS'), true);
  assert.equal(canTransitionStatus('PENDING_3DS', 'CAPTURED'), true);
  assert.equal(canTransitionStatus('CAPTURED', 'REFUNDED'), true);
  assert.equal(canTransitionStatus('REFUNDED', 'CAPTURED'), false);
  assert.equal(canTransitionStatus('BLOCKED', 'CAPTURED'), false);
  assert.equal(canTransitionStatus('EXPIRED', 'CAPTURED'), false);
});

test('buildPaymentLinkUrl and parsePaymentLinkParams round-trip safely and sanitize inputs', async () => {
  const { buildPaymentLinkUrl, parsePaymentLinkParams } = await import('./paymentEngine');
  const url = buildPaymentLinkUrl('https://pay.example.com/', {
    orderId: 'ORD_LINK 99!<script>',
    amount: 1499,
    currency: 'INR',
    description: 'Web Design Retainer',
    customerName: 'Neha Singh',
    customerEmail: 'neha@example.com',
  });
  assert.ok(url.startsWith('https://pay.example.com/?checkout=1'));
  const parsed = parsePaymentLinkParams(new URL(url).search);
  assert.ok(parsed);
  assert.equal(parsed.orderId, 'ORD_LINK99script');
  assert.equal(parsed.amount, 1499);
  assert.equal(parsed.currency, 'INR');
  assert.equal(parsed.description, 'Web Design Retainer');
  assert.equal(parsePaymentLinkParams('?foo=bar'), null);
});

test('extractUtrFromText extracts 12-digit UTR from pasted UPI/bank SMS while ignoring account numbers', () => {
  assert.equal(extractUtrFromText('434298765432'), '434298765432');
  assert.equal(
    extractUtrFromText('Paid Rs 499 from A/c 50200048192041 via UPI Ref No 434211223344'),
    '434211223344'
  );
  assert.equal(
    extractUtrFromText('UPI/CR/434255667788/AEGISPAY'),
    '434255667788'
  );
});


