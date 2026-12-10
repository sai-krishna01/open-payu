import test from 'node:test';
import assert from 'node:assert/strict';
import { computeClientFingerprint, evaluateRisk, validateWebhookUrlSafe } from './securityEngine';

const baseConfig = {
  deviceFingerprint: 'fp_clean12345678',
  bannedFingerprints: ['fp_banned999999'],
  recentAttemptsFromDevice: 1,
  velocityLimitPerMin: 5,
  maxTransactionAmount: 100000,
  threeDsThreshold: 2500,
  codMaxAmount: 5000,
  blockedBins: ['400000'],
};

test('evaluateRisk allows clean low-value card transaction', () => {
  const res = evaluateRisk({
    ...baseConfig,
    amount: 1200,
    method: 'CARD',
    cardBin: '424242',
    customerEmail: 'alice@company.com',
  });
  assert.equal(res.decision, 'ALLOW');
  assert.ok(res.score < 40);
});

test('evaluateRisk requires 3-D Secure challenge above threshold', () => {
  const res = evaluateRisk({
    ...baseConfig,
    amount: 5000,
    method: 'CARD',
    cardBin: '424242',
    customerEmail: 'alice@company.com',
  });
  assert.equal(res.decision, 'CHALLENGE_3DS');
});

test('evaluateRisk blocks banned device, blocked BIN, velocity burst, and excess COD', () => {
  assert.equal(
    evaluateRisk({ ...baseConfig, amount: 500, method: 'UPI', deviceFingerprint: 'fp_banned999999' }).decision,
    'BLOCK'
  );
  assert.equal(
    evaluateRisk({ ...baseConfig, amount: 500, method: 'CARD', cardBin: '400000' }).decision,
    'BLOCK'
  );
  assert.equal(
    evaluateRisk({ ...baseConfig, amount: 500, method: 'UPI', recentAttemptsFromDevice: 5 }).decision,
    'BLOCK'
  );
  assert.equal(
    evaluateRisk({ ...baseConfig, amount: 8000, method: 'COD' }).decision,
    'BLOCK'
  );
});

test('validateWebhookUrlSafe blocks SSRF targets and accepts public HTTPS endpoints', () => {
  assert.equal(validateWebhookUrlSafe('https://api.merchant.example/webhooks').valid, true);
  assert.equal(validateWebhookUrlSafe('').valid, true);
  assert.equal(validateWebhookUrlSafe('http://localhost:8080/hook').valid, false);
  assert.equal(validateWebhookUrlSafe('http://127.0.0.1/admin').valid, false);
  assert.equal(validateWebhookUrlSafe('http://169.254.169.254/latest/meta-data/').valid, false);
  assert.equal(validateWebhookUrlSafe('http://10.0.0.5/internal').valid, false);
  assert.equal(validateWebhookUrlSafe('http://192.168.1.1/router').valid, false);
  assert.equal(validateWebhookUrlSafe('javascript:alert(1)').valid, false);
});

test('computeClientFingerprint is deterministic for identical browser signals', () => {
  const sig = {
    userAgent: 'Mozilla/5.0 Test',
    platform: 'Linux',
    language: 'en-US',
    timezone: 'UTC',
    screen: '1440x900',
    cores: 8,
  };
  const fp1 = computeClientFingerprint(sig);
  const fp2 = computeClientFingerprint(sig);
  assert.equal(fp1, fp2);
  assert.match(fp1, /^fp_[0-9a-f]{16}$/);
});
