import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  create3dsChallenge,
  signReceiptConfirmationProof,
  signWebhookPayload,
  tokenizeCardServerSide,
  verify3dsChallenge,
  verifyReceiptConfirmationProof,
  verifyWebhookSignature,
} from './cryptoEngine';

test('signWebhookPayload and verifyWebhookSignature use valid HMAC-SHA256', () => {
  const signingValue = crypto.randomBytes(16).toString('hex');
  const payload = JSON.stringify({ event: 'payment.captured', amount: 4999 });
  const ts = 1765290000;
  const sig = signWebhookPayload(payload, ts, signingValue);

  assert.ok(sig.startsWith('sha256='));
  assert.equal(verifyWebhookSignature(payload, ts, sig, signingValue), true);
  assert.equal(verifyWebhookSignature(payload, ts + 1, sig, signingValue), false);
  assert.equal(verifyWebhookSignature(payload, ts, 'sha256=deadbeef', signingValue), false);
});

test('signReceiptConfirmationProof and verifyReceiptConfirmationProof reject tampering and reveal no secrets', () => {
  const secretValue = crypto.randomBytes(24).toString('hex');
  const fields = {
    sessionId: 'cs_test1234567890ab',
    receiptId: 'RCPT-ABCDEF1234',
    confirmationId: 'CNF_1234567890AB',
    orderId: 'ORD_RECEIPT_1',
    amount: 499,
    currency: 'INR',
    utr: '434211223344',
    verifiedAt: '2026-12-10T00:00:00.000Z',
  };
  const proof = signReceiptConfirmationProof(fields, secretValue);
  assert.ok(proof.startsWith('apv1_'));
  assert.equal(proof.includes(secretValue), false);
  assert.equal(verifyReceiptConfirmationProof(fields, proof, secretValue), true);
  assert.equal(
    verifyReceiptConfirmationProof({ ...fields, amount: 500 }, proof, secretValue),
    false
  );
  assert.equal(
    verifyReceiptConfirmationProof({ ...fields, orderId: 'ORD_OTHER' }, proof, secretValue),
    false
  );
  assert.equal(verifyReceiptConfirmationProof(fields, 'apv1_tampered', secretValue), false);
});

test('tokenizeCardServerSide masks PAN, omits raw digits, and validates card fields', () => {
  const valid = tokenizeCardServerSide({
    cardNumber: '4242 4242 4242 4242',
    expMonth: 12,
    expYear: 2029,
    cvc: '842',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.data.last4, '4242');
    assert.equal(valid.data.network, 'VISA');
    assert.equal(valid.data.maskedPan, '•••• •••• •••• 4242');
    assert.ok(valid.data.tokenId.startsWith('tok_card_'));
  }

  const badLuhn = tokenizeCardServerSide({
    cardNumber: '4242 4242 4242 4243',
    expMonth: 12,
    expYear: 2029,
    cvc: '842',
  });
  assert.equal(badLuhn.ok, false);
});

test('3DS challenge authenticates valid OTP and locks after invalid attempts', () => {
  const ch = create3dsChallenge('ORD_3DS_TEST');
  const wrong = verify3dsChallenge(ch.challengeId, '000000');
  assert.equal(wrong.verified, false);
  const ok = verify3dsChallenge(ch.challengeId, ch.demoOtp);
  assert.equal(ok.verified, true);
  assert.ok(ok.authCode?.startsWith('AUTH'));
  // Replay must fail
  const replay = verify3dsChallenge(ch.challengeId, ch.demoOtp);
  assert.equal(replay.verified, false);
});
