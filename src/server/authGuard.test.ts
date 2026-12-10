import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildConsoleBootstrapPayload,
  evaluateMerchantAuthorization,
  isSameOriginBrowserRequest,
} from './authGuard';

function randomTestValue(byteLength = 16): string {
  return crypto.randomBytes(byteLength).toString('hex');
}

test('console bootstrap payload exposes only non-secret status booleans', () => {
  const payload = buildConsoleBootstrapPayload({
    hasApiKey: true,
    hasBridgeSecret: true,
    hasWebhookSigningKey: true,
    gatewayOrigin: 'https://pay.example.com',
  });

  assert.equal(payload.apiKeyConfigured, true);
  assert.equal(payload.bridgeSecretConfigured, true);
  assert.equal(payload.webhookSecretConfigured, true);
  assert.equal(payload.zeroKeyCheckoutEnabled, true);
  assert.equal('consoleToken' in (payload as unknown as Record<string, unknown>), false);
  assert.deepEqual(Object.keys(payload).sort(), [
    'apiKeyConfigured',
    'bridgeSecretConfigured',
    'gatewayOrigin',
    'webhookSecretConfigured',
    'zeroKeyCheckoutEnabled',
  ]);
});

test('when GATEWAY_API_KEY is configured, same-origin headers alone cannot bypass auth', () => {
  const expectedBearer = randomTestValue(16);
  const wrongBearer = randomTestValue(16);
  const expectedBridge = randomTestValue(16);
  const cfg = {
    envApiKey: expectedBearer,
    envBridgeSecret: expectedBridge,
    allowBridgeSecret: false,
  };

  // Same-origin header without Bearer token must be rejected in production
  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'pay.example.com',
        origin: 'https://pay.example.com',
        'x-requested-with': 'AegisPayConsole',
        'sec-fetch-site': 'same-origin',
      },
      cfg
    ),
    false
  );

  // Wrong Bearer token must be rejected
  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'pay.example.com',
        authorization: `Bearer ${wrongBearer}`,
      },
      cfg
    ),
    false
  );

  // Exact Bearer token succeeds
  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'pay.example.com',
        authorization: `Bearer ${expectedBearer}`,
      },
      cfg
    ),
    true
  );

  // Bridge secret only works when allowBridgeSecret is true
  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'pay.example.com',
        'x-aegispay-bridge-secret': expectedBridge,
      },
      cfg
    ),
    false
  );
  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'pay.example.com',
        'x-aegispay-bridge-secret': expectedBridge,
      },
      { ...cfg, allowBridgeSecret: true }
    ),
    true
  );
});

test('in local preview (no GATEWAY_API_KEY), blocks cross-origin and missing-header calls while allowing same-origin console', () => {
  const cfg = { envApiKey: '', envBridgeSecret: '' };

  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'localhost:3000',
        origin: 'https://evil.example.com',
        'x-requested-with': 'AegisPayConsole',
      },
      cfg
    ),
    false
  );

  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
      },
      cfg
    ),
    false
  );

  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'cross-site',
        'x-requested-with': 'AegisPayConsole',
      },
      cfg
    ),
    false
  );

  assert.equal(
    evaluateMerchantAuthorization(
      {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
        'x-requested-with': 'AegisPayConsole',
      },
      cfg
    ),
    true
  );
});

test('isSameOriginBrowserRequest rejects javascript/invalid origins and mismatched hosts', () => {
  assert.equal(
    isSameOriginBrowserRequest({
      host: 'localhost:3000',
      origin: 'javascript:alert(1)',
    }),
    false
  );
  assert.equal(
    isSameOriginBrowserRequest({
      host: 'localhost:3000',
      referer: 'http://localhost:3000/developers',
      'sec-fetch-site': 'same-origin',
    }),
    true
  );
  // Hosted same-origin GET / SSE where browser omits Origin and proxy strips Referer
  assert.equal(
    isSameOriginBrowserRequest({
      host: 'pay.myshop.example',
      'sec-fetch-site': 'same-origin',
    }),
    true
  );
  // Raw curl / non-browser request without Origin, Referer, or Sec-Fetch-Site stays blocked
  assert.equal(
    isSameOriginBrowserRequest({
      host: 'pay.myshop.example',
    }),
    false
  );
});
