import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDemoStoreHtml,
  DEFAULT_PUBLIC_MERCHANT_PROFILE,
  MerchantProfileStore,
  sanitizePublicCheckoutInput,
  SlidingWindowRateLimiter,
} from './publicCheckout';

test('sanitizePublicCheckoutInput creates valid zero-key session using default merchant profile and strips caller webhookUrl', () => {
  const profile = {
    ...DEFAULT_PUBLIC_MERCHANT_PROFILE,
    merchantName: 'Acme Books',
    merchantVpa: 'acme.books@okaxis',
    webhookUrl: 'https://hooks.acmebooks.example/pay',
  };

  const result = sanitizePublicCheckoutInput(
    {
      amount: 499,
      currency: 'INR',
      description: 'Clean Code Ebook',
      webhookUrl: 'https://evil-ssrf.example/steal',
    },
    profile
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.amount, 499);
  assert.equal(result.data.merchantVpa, 'acme.books@okaxis');
  assert.equal(result.data.merchantName, 'Acme Books');
  // Must use merchant's own saved webhook, NEVER the untrusted caller webhookUrl
  assert.equal(result.data.webhookUrl, 'https://hooks.acmebooks.example/pay');
});

test('sanitizePublicCheckoutInput supports custom upiId override for third-party static websites without leaking default webhook or bank details', () => {
  const profile = {
    ...DEFAULT_PUBLIC_MERCHANT_PROFILE,
    merchantVpa: 'host.owner@okaxis',
    payoutAccountNumber: '50200048291041',
    webhookUrl: 'https://hooks.hostowner.example/pay',
  };

  const result = sanitizePublicCheckoutInput(
    {
      amount: 1200,
      upiId: 'other.shop@okhdfcbank',
      merchantName: 'Other Shop',
      returnUrl: 'https://othershop.example/thanks',
    },
    profile
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.merchantVpa, 'other.shop@okhdfcbank');
  assert.equal(result.data.merchantName, 'Other Shop');
  assert.equal(result.data.payoutAccountNumber, '');
  assert.equal(result.data.webhookUrl, '');
  assert.equal(result.data.returnUrl, 'https://othershop.example/thanks');
});

test('sanitizePublicCheckoutInput rejects invalid amounts, malformed UPI IDs, and javascript: returnUrls', () => {
  const badAmount = sanitizePublicCheckoutInput({ amount: -10 }, DEFAULT_PUBLIC_MERCHANT_PROFILE);
  assert.equal(badAmount.ok, false);

  const badUpi = sanitizePublicCheckoutInput(
    { amount: 100, upiId: 'not-a-upi-handle' },
    DEFAULT_PUBLIC_MERCHANT_PROFILE
  );
  assert.equal(badUpi.ok, false);

  const badReturn = sanitizePublicCheckoutInput(
    { amount: 100, returnUrl: 'javascript:alert(1)' },
    DEFAULT_PUBLIC_MERCHANT_PROFILE
  );
  assert.equal(badReturn.ok, false);
});

test('SlidingWindowRateLimiter enforces per-IP limits and resets after window elapses', () => {
  const limiter = new SlidingWindowRateLimiter(2, 1000);
  assert.equal(limiter.allow('1.2.3.4', 1000).allowed, true);
  assert.equal(limiter.allow('1.2.3.4', 1200).allowed, true);
  assert.equal(limiter.allow('1.2.3.4', 1500).allowed, false);
  // Different IP is unaffected
  assert.equal(limiter.allow('5.6.7.8', 1500).allowed, true);
  // Original IP allowed again after window expires
  assert.equal(limiter.allow('1.2.3.4', 2100).allowed, true);
});

test('MerchantProfileStore updates validated payout fields and buildDemoStoreHtml escapes HTML', () => {
  const store = new MerchantProfileStore(null);
  const updated = store.updateProfile({
    merchantName: 'Store <script>alert(1)</script>',
    merchantVpa: 'safe.store@okaxis',
    accentColor: '#047857',
    upiVerificationMode: 'AUTO_CAPTURE',
  });
  assert.equal(updated.merchantVpa, 'safe.store@okaxis');
  assert.equal(updated.accentColor, '#047857');
  assert.equal(updated.upiVerificationMode, 'AUTO_CAPTURE');

  // Own store inherits sandbox autoCaptureOnUtr when configured
  const ownCheckout = sanitizePublicCheckoutInput({ amount: 499 }, updated);
  assert.equal(ownCheckout.ok, true);
  if (ownCheckout.ok) {
    assert.equal(ownCheckout.data.autoCaptureOnUtr, true);
  }

  // Third-party custom upiId override must NEVER inherit merchant sandbox autoCaptureOnUtr
  const thirdPartyCheckout = sanitizePublicCheckoutInput(
    { amount: 499, upiId: 'external@okicici' },
    updated
  );
  assert.equal(thirdPartyCheckout.ok, true);
  if (thirdPartyCheckout.ok) {
    assert.equal(thirdPartyCheckout.data.autoCaptureOnUtr, false);
  }

  const html = buildDemoStoreHtml(updated);
  assert.equal(html.includes('<script>alert(1)</script>'), false);
  assert.equal(html.includes('data-aegispay-amount="299"'), true);
  assert.equal(html.includes('AegisPay.pay('), true);
  assert.equal(html.includes('cart-checkout-btn'), true);
  assert.equal(html.includes('items: cartItems'), true);
});

