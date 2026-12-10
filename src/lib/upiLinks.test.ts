import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCleanUpiQuery,
  buildUpiAppLaunchers,
  buildUpiLaunchPath,
  detectUpiPlatform,
  isSafeUpiHref,
} from './upiLinks';

test('buildCleanUpiQuery encodes spaces with %20 instead of + and omits tr for personal VPA compatibility', () => {
  const qs = buildCleanUpiQuery({
    vpa: 'store@okaxis',
    merchantName: 'AegisPay Commerce',
    amount: 555,
    orderId: 'ORD_991',
    currency: 'INR',
  });
  assert.ok(qs.includes('pa=store%40okaxis'));
  assert.ok(qs.includes('pn=AegisPay%20Commerce'));
  assert.ok(qs.includes('tn=Order%20ORD_991'));
  assert.ok(qs.includes('am=555.00'));
  assert.equal(qs.includes('+'), false);
  assert.equal(qs.includes('tr='), false);

  const noAmt = buildCleanUpiQuery({
    vpa: 'store@okaxis',
    merchantName: 'AegisPay Commerce',
    orderId: 'ORD_991',
    includeAmount: false,
  });
  assert.equal(noAmt.includes('am='), false);
  assert.ok(noAmt.includes('pa=store%40okaxis'));
});

test('detectUpiPlatform distinguishes Android Chrome, Android WebView, iOS, and desktop', () => {
  assert.equal(
    detectUpiPlatform(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
    ),
    'android_chrome'
  );
  assert.equal(
    detectUpiPlatform(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36'
    ),
    'android'
  );
  assert.equal(
    detectUpiPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15'),
    'ios'
  );
  assert.equal(
    detectUpiPlatform('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126.0.0.0'),
    'desktop'
  );
});

test('buildUpiAppLaunchers uses universal upi:// primary link and NPCI Android package intents with fallback URL', () => {
  const androidLaunchers = buildUpiAppLaunchers({
    vpa: '7036220910@nyes',
    merchantName: 'AegisPay Store',
    amount: 250,
    orderId: 'ORD_ANDROID1',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0.0.0 Mobile Safari/537.36',
    fallbackOrigin: 'https://pay.example.com',
    sessionId: 'cs_1234567890abcdef',
  });
  assert.ok(androidLaunchers);
  assert.equal(androidLaunchers.platform, 'android_chrome');
  assert.ok(androidLaunchers.primaryHref.startsWith('upi://pay?'));
  assert.ok(androidLaunchers.noAmountUpiUri.startsWith('upi://pay?'));
  assert.equal(androidLaunchers.noAmountUpiUri.includes('am='), false);
  assert.ok(androidLaunchers.androidChooserIntent.includes('action=android.intent.action.VIEW'));

  const gpay = androidLaunchers.apps.find((a) => a.id === 'gpay');
  const phonepe = androidLaunchers.apps.find((a) => a.id === 'phonepe');
  assert.ok(gpay?.href.includes('scheme=upi;action=android.intent.action.VIEW;package=com.google.android.apps.nbu.paisa.user;'));
  assert.ok(gpay?.href.includes('S.browser_fallback_url=https%3A%2F%2Fpay.example.com'));
  assert.ok(phonepe?.href.includes('package=com.phonepe.app'));

  const iosLaunchers = buildUpiAppLaunchers({
    vpa: 'merchant@okhdfcbank',
    merchantName: 'AegisPay Store',
    amount: 250,
    orderId: 'ORD_IOS1',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15',
  });
  assert.ok(iosLaunchers);
  assert.equal(iosLaunchers.platform, 'ios');
  assert.ok(iosLaunchers.primaryHref.startsWith('upi://pay?'));
  assert.ok(iosLaunchers.apps.find((a) => a.id === 'gpay')?.href.startsWith('gpay://upi/pay?'));
  assert.ok(iosLaunchers.apps.find((a) => a.id === 'phonepe')?.href.startsWith('phonepe://pay?'));

  // Rejects invalid / injection VPA
  assert.equal(
    buildUpiAppLaunchers({
      vpa: 'javascript:alert(1)',
      merchantName: 'Bad',
      amount: 100,
      orderId: 'ORD_BAD',
    }),
    null
  );
});

test('buildUpiLaunchPath prefers tamper-proof sessionId when present', () => {
  const withSession = buildUpiLaunchPath({
    sessionId: 'cs_abcdef1234567890',
    vpa: '7036220910@nyes',
    merchantName: 'Store',
    amount: 199,
    orderId: 'ORD_1',
    app: 'phonepe',
  });
  assert.equal(withSession, '/upi-launch?session=cs_abcdef1234567890&app=phonepe');

  const withoutSession = buildUpiLaunchPath({
    vpa: '7036220910@nyes',
    merchantName: 'Store',
    amount: 199,
    orderId: 'ORD_1',
    currency: 'INR',
    app: 'gpay',
  });
  assert.ok(withoutSession.startsWith('/upi-launch?'));
  assert.ok(withoutSession.includes('pa=7036220910%40nyes'));
  assert.ok(withoutSession.includes('app=gpay'));
});

test('isSafeUpiHref strictly whitelists UPI and known UPI intent schemes', () => {
  assert.equal(isSafeUpiHref('upi://pay?pa=store%40okaxis&am=10.00&cu=INR'), true);
  assert.equal(
    isSafeUpiHref(
      'intent://pay?pa=store%40okaxis&am=10.00#Intent;scheme=upi;action=android.intent.action.VIEW;package=com.phonepe.app;S.browser_fallback_url=https%3A%2F%2Fpay.example.com%2Fupi-launch;end'
    ),
    true
  );
  assert.equal(isSafeUpiHref('javascript:alert(1)'), false);
  assert.equal(
    isSafeUpiHref('intent://evil?x=1#Intent;scheme=http;package=com.evil.malware;end'),
    false
  );
  assert.equal(isSafeUpiHref('https://phishing.example.com'), false);
});
