import test from 'node:test';
import assert from 'node:assert/strict';
import { renderUpiLaunchHtml } from './upiLaunchPage';

test('renderUpiLaunchHtml generates safe top-level launcher with all UPI apps and no-amount fallback', () => {
  const html = renderUpiLaunchHtml({
    vpa: '7036220910@nyes',
    merchantName: 'AegisPay <Store>',
    amount: 499,
    currency: 'INR',
    orderId: 'ORD_LAUNCH1',
    app: 'upi',
    sessionId: 'cs_1234567890abcdef',
    origin: 'https://pay.example.com',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
  });

  assert.ok(html);
  assert.ok(html.includes('AegisPay &lt;Store&gt;'));
  assert.equal(html.includes('AegisPay <Store>'), false);
  assert.ok(html.includes('upi://pay?pa=7036220910%40nyes'));
  assert.ok(html.includes('com.google.android.apps.nbu.paisa.user'));
  assert.ok(html.includes('com.phonepe.app'));
  assert.ok(html.includes('net.one97.paytm'));
  assert.ok(html.includes('in.org.npci.upiapp'));
  assert.ok(html.includes('Open &amp; Enter Amount Manually'));
  assert.ok(html.includes('/?session=cs_1234567890abcdef'));
});

test('renderUpiLaunchHtml rejects invalid VPA injection attempts', () => {
  const html = renderUpiLaunchHtml({
    vpa: 'javascript:alert(1)',
    merchantName: 'Bad',
    amount: 100,
    currency: 'INR',
    orderId: 'ORD_BAD',
    app: 'upi',
    origin: 'https://pay.example.com',
  });
  assert.equal(html, null);
});
