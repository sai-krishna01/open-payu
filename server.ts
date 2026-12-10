import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { createServer as createViteServer } from 'vite';
import { buildUpiIntentUri } from './src/lib/paymentEngine';
import { validateWebhookUrlSafe } from './src/lib/securityEngine';
import {
  buildConsoleBootstrapPayload,
  evaluateMerchantAuthorization,
  isSameOriginBrowserRequest,
} from './src/server/authGuard';
import {
  create3dsChallenge,
  signReceiptConfirmationProof,
  signWebhookPayload,
  tokenizeCardServerSide,
  verify3dsChallenge,
  verifyReceiptConfirmationProof,
  verifyWebhookSignature,
} from './src/server/cryptoEngine';
import { buildEmbedSdkScript } from './src/server/embedSdk';
import {
  PaymentVerificationStore,
  type ServerCheckoutSession,
} from './src/server/paymentVerificationEngine';
import { ConsoleStateStore } from './src/server/consoleStateStore';
import {
  buildDemoStoreHtml,
  MerchantProfileStore,
  sanitizePublicCheckoutInput,
  SlidingWindowRateLimiter,
} from './src/server/publicCheckout';
import { RuntimeVault } from './src/server/runtimeVault';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Fixed server-confined persistence paths for zero-key self-hosted deployments
const DATA_DIR = path.resolve(__dirname, 'data');
const SESSIONS_DB_PATH = path.resolve(DATA_DIR, 'gateway-sessions.json');
const MERCHANT_PROFILE_PATH = path.resolve(DATA_DIR, 'merchant-profile.json');
const CONSOLE_STATE_PATH = path.resolve(DATA_DIR, 'gateway-state.json');
const RUNTIME_VAULT_PATH = path.resolve(DATA_DIR, 'runtime-vault.json');
if (
  !SESSIONS_DB_PATH.startsWith(DATA_DIR + path.sep) ||
  !MERCHANT_PROFILE_PATH.startsWith(DATA_DIR + path.sep) ||
  !CONSOLE_STATE_PATH.startsWith(DATA_DIR + path.sep) ||
  !RUNTIME_VAULT_PATH.startsWith(DATA_DIR + path.sep)
) {
  throw new Error('Invalid persistence path configuration.');
}

// Auto-managed persistent server signing key & personal bank-SMS hook (zero env vars required)
const runtimeVault = new RuntimeVault(RUNTIME_VAULT_PATH);
const ENV_WEBHOOK_SECRET_RAW = (process.env.GATEWAY_WEBHOOK_SECRET || '').trim();
const WEBHOOK_SIGNING_SECRET =
  ENV_WEBHOOK_SECRET_RAW.length >= 16
    ? ENV_WEBHOOK_SECRET_RAW
    : runtimeVault.getSigningSecret();

const ENV_API_KEY = (process.env.GATEWAY_API_KEY || '').trim();
const ENV_BRIDGE_SECRET = (process.env.BANK_BRIDGE_SECRET || '').trim();

const verificationStore = new PaymentVerificationStore(SESSIONS_DB_PATH);
const merchantProfileStore = new MerchantProfileStore(MERCHANT_PROFILE_PATH);
const consoleStateStore = new ConsoleStateStore(CONSOLE_STATE_PATH);
const publicCheckoutLimiter = new SlidingWindowRateLimiter(30, 60_000);
const bankHookLimiter = new SlidingWindowRateLimiter(60, 60_000);



function getRequestOrigin(req: Request): string {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim();
  if (host) {
    const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
    const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const proto =
      forwardedProto === 'https' || forwardedProto === 'http'
        ? forwardedProto
        : isLocalHost
          ? 'http'
          : req.protocol || 'https';
    return `${proto}://${host}`;
  }
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (envUrl && /^https?:\/\//i.test(envUrl)) {
    return envUrl;
  }
  return 'http://localhost:3000';
}

function isAuthorizedMerchantRequest(req: Request, allowBridgeSecret = false): boolean {
  return evaluateMerchantAuthorization(req.headers, {
    envApiKey: ENV_API_KEY,
    envBridgeSecret: ENV_BRIDGE_SECRET,
    allowBridgeSecret,
  });
}

/**
 * Customer-safe public projection of a server checkout session (omits internal webhook URLs & alert IDs).
 */
async function buildPublicSessionPayload(session: ServerCheckoutSession, origin: string) {
  let upiUri = '';
  let upiQrDataUrl = '';
  if (session.merchantVpa && session.merchantVpa.includes('@')) {
    upiUri = buildUpiIntentUri({
      vpa: session.merchantVpa,
      merchantName: session.merchantName,
      amount: session.amount,
      orderId: session.orderId,
      currency: session.currency,
    });
    try {
      upiQrDataUrl = await QRCode.toDataURL(upiUri, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 240,
        color: { dark: '#0F172A', light: '#FFFFFF' },
      });
    } catch {
      upiQrDataUrl = '';
    }
  }

  const gatewayConfirmed = session.status === 'CONFIRMED' && Boolean(session.receiptId);
  const confirmationProof = gatewayConfirmed
    ? signReceiptConfirmationProof(
        {
          sessionId: session.id,
          receiptId: session.receiptId,
          confirmationId: session.confirmationId,
          orderId: session.orderId,
          amount: session.amount,
          currency: session.currency,
          utr: session.submittedUtr,
          verifiedAt: session.verifiedAt,
        },
        WEBHOOK_SIGNING_SECRET
      )
    : '';

  return {
    id: session.id,
    orderId: session.orderId,
    amount: session.amount,
    currency: session.currency,
    description: session.description,
    merchantName: session.merchantName,
    merchantSupportEmail: session.merchantSupportEmail,
    accentColor: session.accentColor,
    merchantVpa: session.merchantVpa,
    payoutAccountName: session.payoutAccountName,
    payoutBankName: session.payoutBankName,
    payoutAccountNumber: session.payoutAccountNumber,
    payoutIfscOrSwift: session.payoutIfscOrSwift,
    customerName: session.customerName,
    customerEmail: session.customerEmail,
    returnUrl: session.returnUrl,
    status: session.status,
    submittedUtr: session.submittedUtr,
    submittedRail: session.submittedRail,
    verifiedBy: session.verifiedBy,
    verifiedAt: session.verifiedAt,
    receiptId: session.receiptId,
    confirmationId: session.confirmationId,
    gatewayConfirmed,
    confirmationProof,
    webhookDeliveryStatus: session.webhookDeliveryStatus,
    webhookHttpCode: session.webhookHttpCode,
    createdAt: session.createdAt,
    expiresAt: session.expiresAt,
    checkoutUrl: `${origin}/?session=${encodeURIComponent(session.id)}`,
    upiUri,
    upiQrDataUrl,
  };
}

/**
 * Dispatches a real outbound HTTPS POST webhook signed with HMAC-SHA256
 * after passing strict SSRF URL validation.
 */
async function dispatchRealSignedWebhook(
  session: ServerCheckoutSession,
  eventName: 'payment.confirmed' | 'payment.rejected'
): Promise<{ status: 'DELIVERED' | 'FAILED' | 'SKIPPED'; httpCode: number; signature: string }> {
  const endpoint = session.webhookUrl.trim();
  const timestampSec = Math.floor(Date.now() / 1000);
  const deliveryId = `whd_${crypto.randomBytes(6).toString('hex')}`;
  const body = JSON.stringify({
    deliveryId,
    event: eventName,
    timestamp: timestampSec,
    sessionId: session.id,
    receiptId: session.receiptId,
    confirmationId: session.confirmationId,
    orderId: session.orderId,
    amount: session.amount,
    currency: session.currency,
    status: session.status,
    utr: session.submittedUtr,
    verifiedBy: session.verifiedBy,
    verifiedAt: session.verifiedAt,
  });
  const signature = signWebhookPayload(body, timestampSec, WEBHOOK_SIGNING_SECRET);

  if (!endpoint) {
    verificationStore.recordWebhookOutcome(session.id, 'SKIPPED', 0);
    return { status: 'SKIPPED', httpCode: 0, signature };
  }

  const safety = validateWebhookUrlSafe(endpoint);
  if (!safety.valid) {
    verificationStore.recordWebhookOutcome(session.id, 'FAILED', 0);
    return { status: 'FAILED', httpCode: 0, signature };
  }

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'AegisPay-OpenSource-Gateway/1.0',
        'X-AegisPay-Signature': signature,
        'X-AegisPay-Timestamp': String(timestampSec),
        'X-AegisPay-Delivery-Id': deliveryId,
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    const delivered = response.ok ? 'DELIVERED' : 'FAILED';
    verificationStore.recordWebhookOutcome(session.id, delivered, response.status);
    return { status: delivered, httpCode: response.status, signature };
  } catch {
    verificationStore.recordWebhookOutcome(session.id, 'FAILED', 0);
    return { status: 'FAILED', httpCode: 0, signature };
  }
}

function setPublicNoCredentialsCors(res: Response) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '64kb' }));

  // Defensive security headers on all API endpoints (never cache sensitive payloads or leak referers)
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // =========================================================================
  // OPEN-SOURCE DROP-IN CHECKOUT SDK (/sdk/aegispay.js) & LIVE DEMO STORE
  // =========================================================================
  app.get('/sdk/aegispay.js', (req, res) => {
    const origin = getRequestOrigin(req);
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(buildEmbedSdkScript(origin));
  });

  // Live standalone plain-HTML website demo showing zero-API-key integration
  app.get('/demo-store.html', (_req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(buildDemoStoreHtml(merchantProfileStore.getProfile()));
  });

  // Default merchant payout profile synced from console (authenticated merchant-only read)
  app.get('/api/gateway/merchant-profile', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const profile = merchantProfileStore.getProfile();
    res.json({
      merchantName: profile.merchantName,
      merchantSupportEmail: profile.merchantSupportEmail,
      accentColor: profile.accentColor,
      currency: profile.currency,
      merchantVpa: profile.merchantVpa,
      payoutAccountName: profile.payoutAccountName,
      payoutBankName: profile.payoutBankName,
      payoutAccountNumber: profile.payoutAccountNumber,
      payoutIfscOrSwift: profile.payoutIfscOrSwift,
      upiVerificationMode: profile.upiVerificationMode,
      updatedAt: profile.updatedAt,
    });
  });

  app.post('/api/gateway/merchant-profile', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const body = req.body ?? {};
    const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    if (webhookUrl) {
      const check = validateWebhookUrlSafe(webhookUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Webhook URL blocked by security policy.' });
        return;
      }
    }
    const updated = merchantProfileStore.updateProfile({
      merchantName: typeof body.merchantName === 'string' ? body.merchantName : undefined,
      merchantSupportEmail:
        typeof body.merchantSupportEmail === 'string' ? body.merchantSupportEmail : undefined,
      accentColor: typeof body.accentColor === 'string' ? body.accentColor : undefined,
      currency:
        body.currency === 'USD' || body.currency === 'EUR' || body.currency === 'INR'
          ? body.currency
          : undefined,
      merchantVpa: typeof body.merchantVpa === 'string' ? body.merchantVpa : undefined,
      payoutAccountName:
        typeof body.payoutAccountName === 'string' ? body.payoutAccountName : undefined,
      payoutBankName: typeof body.payoutBankName === 'string' ? body.payoutBankName : undefined,
      payoutAccountNumber:
        typeof body.payoutAccountNumber === 'string' ? body.payoutAccountNumber : undefined,
      payoutIfscOrSwift:
        typeof body.payoutIfscOrSwift === 'string' ? body.payoutIfscOrSwift : undefined,
      webhookUrl: typeof body.webhookUrl === 'string' ? webhookUrl : undefined,
      upiVerificationMode:
        body.upiVerificationMode === 'AUTO_CAPTURE' ||
        body.upiVerificationMode === 'MANUAL_REVIEW'
          ? body.upiVerificationMode
          : undefined,
    });
    res.json({ ok: true, profile: updated });
  });

  // Same-origin console status check (strictly non-secret booleans; NEVER returns tokens or keys)
  app.get('/api/gateway/console-bootstrap', (req, res) => {
    const secFetchSite = String(req.headers['sec-fetch-site'] || '').toLowerCase();
    if (secFetchSite !== 'same-origin' && !isSameOriginBrowserRequest(req.headers)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.json(
      buildConsoleBootstrapPayload({
        hasApiKey: Boolean(ENV_API_KEY),
        hasBridgeSecret: Boolean(ENV_BRIDGE_SECRET),
        hasWebhookSigningKey: true,
        gatewayOrigin: getRequestOrigin(req),
      })
    );
  });

  // Self-hosted persistent console state (replaces Firebase; works with zero external keys)
  app.get('/api/gateway/state', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    res.json(consoleStateStore.getState());
  });

  app.put('/api/gateway/state/config', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const body = req.body ?? {};
    const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    if (webhookUrl) {
      const check = validateWebhookUrlSafe(webhookUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Webhook URL blocked by security policy.' });
        return;
      }
    }
    const saved = consoleStateStore.saveConfig(body);
    merchantProfileStore.updateProfile({
      merchantName: saved.brandName,
      merchantSupportEmail: saved.supportEmail,
      accentColor: saved.accentColor,
      currency: saved.currency,
      merchantVpa: saved.upiVpa,
      payoutAccountName: saved.payoutAccountName,
      payoutBankName: saved.payoutBankName,
      payoutAccountNumber: saved.payoutAccountNumber,
      payoutIfscOrSwift: saved.payoutIfscOrSwift,
      webhookUrl: saved.webhookUrl,
      upiVerificationMode: saved.upiVerificationMode,
    });
    res.json({ ok: true, config: saved });
  });

  app.post('/api/gateway/state/transactions', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const body = req.body;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Transaction payload required.' });
      return;
    }
    const saved = consoleStateStore.upsertTransaction(body);
    res.json({ ok: true, transaction: saved });
  });

  app.put('/api/gateway/state/banned-devices', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const devices = Array.isArray(req.body?.devices) ? req.body.devices : [];
    const saved = consoleStateStore.setBannedDevices(devices);
    res.json({ ok: true, devices: saved });
  });

  app.post('/api/gateway/state/webhooks', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const body = req.body;
    if (!body || typeof body !== 'object') {
      res.status(400).json({ error: 'Webhook delivery payload required.' });
      return;
    }
    const saved = consoleStateStore.addWebhook(body);
    res.json({ ok: true, webhook: saved });
  });

  // Personal zero-key Bank SMS/Email forwarder hook URL (works without BANK_BRIDGE_SECRET env var)
  app.get('/api/gateway/bank-hook', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const origin = getRequestOrigin(req);
    const hookPath = runtimeVault.getBankHookPath();
    res.json({ hookPath, hookUrl: `${origin}${hookPath}` });
  });

  app.post('/api/gateway/bank-hook/rotate', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    runtimeVault.rotateBankHookId();
    const origin = getRequestOrigin(req);
    const hookPath = runtimeVault.getBankHookPath();
    res.json({ ok: true, hookPath, hookUrl: `${origin}${hookPath}` });
  });

  // Self-hosted persistence active; external Firebase Cloud Sync is not required
  app.get('/api/gateway/cloud-sync-config', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ enabled: false, error: 'Unauthorized.' });
      return;
    }
    res.json({ enabled: false, mode: 'self-hosted' });
  });

  // Health check
  app.get('/api/gateway/health', (_req, res) => {
    res.json({
      status: 'ok',
      license: 'MIT',
      openSource: true,
      zeroKeyCheckout: true,
      storage: 'self-hosted',
      timestamp: new Date().toISOString(),
    });
  });

  // =========================================================================
  // PUBLIC OPEN-SOURCE REST API v1 — REAL PAYMENT SESSIONS & VERIFICATION
  // =========================================================================

  // CORS preflight for unauthenticated public buyer & zero-key checkout endpoints only
  app.options('/api/v1/public/checkout', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });
  app.options('/api/v1/sessions/:sessionId', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });
  app.options('/api/v1/sessions/:sessionId/submit-utr', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });
  app.options('/api/v1/sessions/:sessionId/events', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });
  app.options('/api/v1/sessions/:sessionId/receipt', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });
  app.options('/api/v1/receipts/verify', (_req, res) => {
    setPublicNoCredentialsCors(res);
    res.status(204).end();
  });

  // ZERO-API-KEY Public Checkout Creation:
  // Allows ANY website, static HTML page, React/Vue app, or mobile WebView to start a real
  // server-verified checkout session with zero API keys and zero backend code.
  // Security: Rate-limited per IP, validates all inputs, never accepts caller webhook URLs,
  // and payment confirmation still requires real bank alert match or merchant console approval.
  app.post('/api/v1/public/checkout', async (req, res) => {
    setPublicNoCredentialsCors(res);
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    const rate = publicCheckoutLimiter.allow(clientIp);
    if (!rate.allowed) {
      res.status(429).json({ error: 'Too many checkout requests. Please wait a minute and retry.' });
      return;
    }

    const sanitized = sanitizePublicCheckoutInput(
      (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>,
      merchantProfileStore.getProfile()
    );
    if (!sanitized.ok) {
      res.status(400).json({ error: sanitized.error });
      return;
    }

    const session = verificationStore.createSession(sanitized.data);
    const origin = getRequestOrigin(req);
    const publicPayload = await buildPublicSessionPayload(session, origin);
    res.status(201).json(publicPayload);
  });

  // Create a tamper-proof server payment session (same-origin console or authenticated caller)
  app.post('/api/v1/sessions', async (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({
        error: 'Unauthorized. For zero-key external integrations, call POST /api/v1/public/checkout.',
      });
      return;
    }

    const body = req.body ?? {};
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
      res.status(400).json({ error: 'Valid positive amount (1 to 10,000,000) is required.' });
      return;
    }

    const merchantVpa = typeof body.merchantVpa === 'string' ? body.merchantVpa.trim() : '';
    if (merchantVpa && !merchantVpa.includes('@')) {
      res.status(400).json({ error: 'merchantVpa must be a valid UPI ID (e.g. merchant@bank).' });
      return;
    }

    const webhookUrl = typeof body.webhookUrl === 'string' ? body.webhookUrl.trim() : '';
    if (webhookUrl) {
      const check = validateWebhookUrlSafe(webhookUrl);
      if (!check.valid) {
        res.status(400).json({ error: check.reason || 'Webhook URL blocked by security policy.' });
        return;
      }
    }

    const session = verificationStore.createSession({
      orderId: typeof body.orderId === 'string' ? body.orderId : '',
      amount,
      currency: body.currency === 'USD' || body.currency === 'EUR' ? body.currency : 'INR',
      description: typeof body.description === 'string' ? body.description : 'Merchant Payment',
      merchantName: typeof body.merchantName === 'string' ? body.merchantName : 'AegisPay Commerce',
      merchantSupportEmail:
        typeof body.merchantSupportEmail === 'string' ? body.merchantSupportEmail : '',
      accentColor: typeof body.accentColor === 'string' ? body.accentColor : '#1D4ED8',
      merchantVpa: merchantVpa || 'aegispay.merchant@okaxis',
      payoutAccountName:
        typeof body.payoutAccountName === 'string' ? body.payoutAccountName : '',
      payoutBankName: typeof body.payoutBankName === 'string' ? body.payoutBankName : '',
      payoutAccountNumber:
        typeof body.payoutAccountNumber === 'string' ? body.payoutAccountNumber : '',
      payoutIfscOrSwift:
        typeof body.payoutIfscOrSwift === 'string' ? body.payoutIfscOrSwift : '',
      customerName: typeof body.customerName === 'string' ? body.customerName : '',
      customerEmail: typeof body.customerEmail === 'string' ? body.customerEmail : '',
      returnUrl: typeof body.returnUrl === 'string' ? body.returnUrl : '',
      webhookUrl,
      autoCaptureOnUtr: merchantProfileStore.getProfile().upiVerificationMode === 'AUTO_CAPTURE',
      ttlMinutes: Number(body.ttlMinutes) || 30,
    });

    const origin = getRequestOrigin(req);
    const publicPayload = await buildPublicSessionPayload(session, origin);
    res.status(201).json(publicPayload);
  });

  // List active server sessions for Merchant Console (authenticated, no wildcard CORS)
  app.get('/api/v1/sessions', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    res.json({
      sessions: verificationStore.listSessions(50),
      bankAlerts: verificationStore.listBankAlerts(50),
    });
  });

  // Public customer/app read endpoint: fetch authoritative session & live verification status
  app.get('/api/v1/sessions/:sessionId', async (req, res) => {
    setPublicNoCredentialsCors(res);
    const session = verificationStore.getSession(String(req.params.sessionId || ''));
    if (!session) {
      res.status(404).json({ error: 'Payment session not found.' });
      return;
    }
    const payload = await buildPublicSessionPayload(session, getRequestOrigin(req));
    res.json(payload);
  });

  // Official verified payment receipt & tamper-proof gateway confirmation (zero API keys needed)
  app.get('/api/v1/sessions/:sessionId/receipt', (req, res) => {
    setPublicNoCredentialsCors(res);
    const session = verificationStore.getSession(String(req.params.sessionId || ''));
    if (!session) {
      res.status(404).json({ error: 'Payment session not found.' });
      return;
    }
    if (session.status !== 'CONFIRMED') {
      res.status(409).json({
        error: 'Official receipt is only available after payment confirmation.',
        status: session.status,
      });
      return;
    }

    const confirmationProof = signReceiptConfirmationProof(
      {
        sessionId: session.id,
        receiptId: session.receiptId,
        confirmationId: session.confirmationId,
        orderId: session.orderId,
        amount: session.amount,
        currency: session.currency,
        utr: session.submittedUtr,
        verifiedAt: session.verifiedAt,
      },
      WEBHOOK_SIGNING_SECRET
    );

    res.json({
      receiptId: session.receiptId,
      confirmationId: session.confirmationId,
      sessionId: session.id,
      orderId: session.orderId,
      amount: session.amount,
      currency: session.currency,
      description: session.description,
      merchantName: session.merchantName,
      merchantVpa: session.merchantVpa,
      merchantSupportEmail: session.merchantSupportEmail,
      customerName: session.customerName,
      customerEmail: session.customerEmail,
      utr: session.submittedUtr,
      rail: session.submittedRail || 'UPI',
      status: session.status,
      verifiedBy: session.verifiedBy,
      verifiedAt: session.verifiedAt,
      gatewayConfirmed: true,
      webhookDeliveryStatus: session.webhookDeliveryStatus,
      confirmationProof,
    });
  });

  // Zero-key public gateway confirmation verifier: lets any website/app verify a receipt proof directly
  app.post('/api/v1/receipts/verify', (req, res) => {
    setPublicNoCredentialsCors(res);
    const body = req.body ?? {};
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : '';
    const proof = typeof body.confirmationProof === 'string' ? body.confirmationProof.trim() : '';

    if (!sessionId || !proof) {
      res.status(400).json({ valid: false, error: 'sessionId and confirmationProof are required.' });
      return;
    }

    const session = verificationStore.getSession(sessionId);
    if (!session || session.status !== 'CONFIRMED') {
      res.json({ valid: false, status: session?.status || 'NOT_FOUND' });
      return;
    }

    const valid = verifyReceiptConfirmationProof(
      {
        sessionId: session.id,
        receiptId: session.receiptId,
        confirmationId: session.confirmationId,
        orderId: session.orderId,
        amount: session.amount,
        currency: session.currency,
        utr: session.submittedUtr,
        verifiedAt: session.verifiedAt,
      },
      proof,
      WEBHOOK_SIGNING_SECRET
    );

    if (!valid) {
      res.json({ valid: false, status: session.status });
      return;
    }

    res.json({
      valid: true,
      gatewayConfirmed: true,
      status: session.status,
      receiptId: session.receiptId,
      confirmationId: session.confirmationId,
      sessionId: session.id,
      orderId: session.orderId,
      amount: session.amount,
      currency: session.currency,
      utr: session.submittedUtr,
      verifiedBy: session.verifiedBy,
      verifiedAt: session.verifiedAt,
    });
  });

  // Real-time Server-Sent Events (SSE) stream so checkout pages & apps auto-complete immediately on verification
  app.get('/api/v1/sessions/:sessionId/events', async (req, res) => {
    setPublicNoCredentialsCors(res);
    const sessionId = String(req.params.sessionId || '');
    const initial = verificationStore.getSession(sessionId);
    if (!initial) {
      res.status(404).json({ error: 'Payment session not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const origin = getRequestOrigin(req);
    let closed = false;

    const sendSnapshot = async (session: ServerCheckoutSession) => {
      if (closed) return;
      try {
        const payload = await buildPublicSessionPayload(session, origin);
        res.write(`event: session\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // Ignore write errors on closing socket
      }
    };

    await sendSnapshot(initial);

    if (
      initial.status === 'CONFIRMED' ||
      initial.status === 'REJECTED' ||
      initial.status === 'EXPIRED'
    ) {
      res.end();
      return;
    }

    const unsubscribe = verificationStore.subscribeSession(sessionId, (updated) => {
      void sendSnapshot(updated).then(() => {
        if (
          !closed &&
          (updated.status === 'CONFIRMED' ||
            updated.status === 'REJECTED' ||
            updated.status === 'EXPIRED')
        ) {
          closed = true;
          clearInterval(heartbeat);
          unsubscribe();
          res.end();
        }
      });
    });

    const heartbeat = setInterval(() => {
      if (closed) return;
      res.write(': ping\n\n');
    }, 15_000);

    req.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  // Public customer endpoint: submit 12-digit UTR / Bank Ref (with anti-replay & instant bank-alert auto-match)
  app.post('/api/v1/sessions/:sessionId/submit-utr', async (req, res) => {
    setPublicNoCredentialsCors(res);
    const body = req.body ?? {};
    const rail = body.rail === 'BANK_TRANSFER' ? 'BANK_TRANSFER' : 'UPI';

    const result = verificationStore.submitCustomerUtr(String(req.params.sessionId || ''), {
      utr: typeof body.utr === 'string' ? body.utr : '',
      rail,
      payerVpa: typeof body.payerVpa === 'string' ? body.payerVpa : undefined,
      customerName: typeof body.customerName === 'string' ? body.customerName : undefined,
      customerEmail: typeof body.customerEmail === 'string' ? body.customerEmail : undefined,
    });

    if (!result.ok || !result.session) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    if (result.autoConfirmed) {
      await dispatchRealSignedWebhook(result.session, 'payment.confirmed');
    }

    const payload = await buildPublicSessionPayload(result.session, getRequestOrigin(req));
    res.json({ ...payload, autoConfirmed: Boolean(result.autoConfirmed) });
  });

  async function handleBankAlertIngestBody(req: Request, res: Response) {
    const body = req.body ?? {};
    const result = verificationStore.ingestBankAlert({
      rawText:
        typeof body.rawText === 'string'
          ? body.rawText
          : typeof body.message === 'string'
            ? body.message
            : undefined,
      amount: body.amount !== undefined ? Number(body.amount) : undefined,
      currency: body.currency === 'USD' || body.currency === 'EUR' ? body.currency : 'INR',
      utr: typeof body.utr === 'string' ? body.utr : undefined,
      orderId: typeof body.orderId === 'string' ? body.orderId : undefined,
      senderHint: typeof body.sender === 'string' ? body.sender : undefined,
      allowedMerchantVpa: merchantProfileStore.getProfile().merchantVpa,
    });

    if (!result.ok || !result.alert) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    let webhookOutcome = null;
    if (result.confirmedSession) {
      webhookOutcome = await dispatchRealSignedWebhook(
        result.confirmedSession,
        'payment.confirmed'
      );
    }

    res.json({
      alert: result.alert,
      matched: Boolean(result.confirmedSession),
      confirmedSession: result.confirmedSession || null,
      webhookOutcome,
    });
  }

  // Zero-Key Personal Bank SMS / Email Alert Hook (works from any phone forwarder without BANK_BRIDGE_SECRET)
  app.post('/api/v1/bank-alerts/hook/:hookId', async (req, res) => {
    const clientIp = String(req.ip || req.socket.remoteAddress || 'unknown');
    const rate = bankHookLimiter.allow(clientIp);
    if (!rate.allowed) {
      res.status(429).json({ error: 'Too many bank alert requests. Please retry shortly.' });
      return;
    }
    const hookId = String(req.params.hookId || '');
    if (!runtimeVault.isValidBankHookId(hookId)) {
      res.status(401).json({ error: 'Invalid or rotated bank alert forwarder URL.' });
      return;
    }
    await handleBankAlertIngestBody(req, res);
  });

  // Real Bank SMS / Email Alert Ingestion Bridge (same-origin console or optional server auth)
  app.post('/api/v1/bank-alerts/ingest', async (req, res) => {
    if (!isAuthorizedMerchantRequest(req, true)) {
      res.status(401).json({
        error: 'Unauthorized. Use your personal Bank Alert Forwarder URL from Receive Money.',
      });
      return;
    }
    await handleBankAlertIngestBody(req, res);
  });

  // Manual Merchant Confirmation (confirms session on server + fires real outbound HMAC webhook)
  app.post('/api/v1/sessions/:sessionId/confirm', async (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const utrOverride = typeof req.body?.utr === 'string' ? req.body.utr : undefined;
    const result = verificationStore.confirmSessionManually(
      String(req.params.sessionId || ''),
      utrOverride
    );
    if (!result.ok || !result.session) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    const webhookOutcome = await dispatchRealSignedWebhook(result.session, 'payment.confirmed');
    res.json({ session: result.session, webhookOutcome });
  });

  // Manual Merchant Rejection (marks session REJECTED + fires signed webhook)
  app.post('/api/v1/sessions/:sessionId/reject', async (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }

    const result = verificationStore.rejectSessionManually(String(req.params.sessionId || ''));
    if (!result.ok || !result.session) {
      res.status(result.statusCode).json({ error: result.error });
      return;
    }

    const webhookOutcome = await dispatchRealSignedWebhook(result.session, 'payment.rejected');
    res.json({ session: result.session, webhookOutcome });
  });

  // =========================================================================
  // EXISTING GATEWAY CRYPTO, CARD TOKENIZATION, 3DS, QR & WEBHOOK ENDPOINTS
  // =========================================================================

  // PCI-safe Card Tokenization & optional 3-D Secure Challenge creation
  app.post('/api/gateway/tokenize-card', (req, res) => {
    const { cardNumber, expMonth, expYear, cvc, require3ds, orderId } = req.body ?? {};
    if (typeof cardNumber !== 'string' || typeof cvc !== 'string') {
      res.status(400).json({ error: 'Card number and CVC are required.' });
      return;
    }

    const result = tokenizeCardServerSide({
      cardNumber,
      expMonth: Number(expMonth),
      expYear: Number(expYear),
      cvc,
    });

    if (!result.ok) {
      res.status(422).json({ error: result.error });
      return;
    }

    const challenge = require3ds ? create3dsChallenge(String(orderId || 'ORD_CARD')) : null;
    const authCode = require3ds ? '' : `AUTH${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const allowSandboxOtpHint =
      process.env.NODE_ENV !== 'production' &&
      req.body?.sandboxMode === true &&
      isAuthorizedMerchantRequest(req);

    res.json({
      token: result.data,
      authCode,
      threeDsChallenge: challenge
        ? {
            challengeId: challenge.challengeId,
            expiresAt: challenge.expiresAt,
            ...(allowSandboxOtpHint ? { demoOtpHint: challenge.demoOtp } : {}),
          }
        : null,
    });
  });

  // 3-D Secure Challenge OTP Verification
  app.post('/api/gateway/verify-3ds', (req, res) => {
    const { challengeId, otp } = req.body ?? {};
    if (typeof challengeId !== 'string' || typeof otp !== 'string') {
      res.status(400).json({ error: 'Challenge ID and OTP are required.' });
      return;
    }

    const verification = verify3dsChallenge(challengeId, otp);
    if (!verification.verified) {
      res.status(401).json({ verified: false, error: verification.error });
      return;
    }

    res.json({ verified: true, authCode: verification.authCode });
  });

  // Genuine ISO/IEC 18004 Scannable UPI QR Code Generator
  app.post('/api/gateway/upi-qr', async (req, res) => {
    const { vpa, merchantName, amount, orderId, currency } = req.body ?? {};
    if (typeof vpa !== 'string' || !vpa.includes('@')) {
      res.status(400).json({ error: 'A valid UPI VPA handle (e.g. merchant@bank) is required.' });
      return;
    }
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0 || numericAmount > 10_000_000) {
      res.status(400).json({ error: 'Amount must be a valid positive number.' });
      return;
    }

    const upiUri = buildUpiIntentUri({
      vpa,
      merchantName: typeof merchantName === 'string' ? merchantName : 'AegisPay Merchant',
      amount: numericAmount,
      orderId: typeof orderId === 'string' ? orderId : 'ORD_UPI',
      currency: typeof currency === 'string' ? currency : 'INR',
    });

    try {
      const qrDataUrl = await QRCode.toDataURL(upiUri, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 240,
        color: {
          dark: '#0F172A',
          light: '#FFFFFF',
        },
      });
      res.json({ upiUri, qrDataUrl });
    } catch {
      res.status(500).json({ error: 'Failed to generate UPI QR matrix.' });
    }
  });

  // Sign and Simulate/Validate SSRF-Safe Webhook Dispatch (merchant-only; prevents signature oracle abuse)
  app.post('/api/gateway/webhooks/sign', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ error: 'Unauthorized.' });
      return;
    }
    const { endpoint, event, payload } = req.body ?? {};
    const urlStr = typeof endpoint === 'string' ? endpoint.trim() : '';
    const urlCheck = validateWebhookUrlSafe(urlStr);
    if (!urlCheck.valid) {
      res.status(400).json({ error: urlCheck.reason });
      return;
    }

    const timestampSec = Math.floor(Date.now() / 1000);
    const deliveryId = `whd_${crypto.randomBytes(6).toString('hex')}`;
    const canonicalPayload = JSON.stringify({
      deliveryId,
      event: typeof event === 'string' ? event : 'payment.captured',
      timestamp: timestampSec,
      ...(typeof payload === 'object' && payload !== null ? payload : {}),
    });

    const signature = signWebhookPayload(canonicalPayload, timestampSec, WEBHOOK_SIGNING_SECRET);

    res.json({
      deliveryId,
      timestamp: timestampSec,
      signature,
      payload: canonicalPayload,
      status: urlStr ? 'SIMULATED' : 'SKIPPED',
      httpCode: urlStr ? 200 : 0,
      headers: {
        'X-AegisPay-Signature': signature,
        'X-AegisPay-Timestamp': String(timestampSec),
        'X-AegisPay-Delivery-Id': deliveryId,
      },
    });
  });

  // Verify HMAC-SHA256 Webhook Signature (merchant-only, timing-safe)
  app.post('/api/gateway/webhooks/verify', (req, res) => {
    if (!isAuthorizedMerchantRequest(req)) {
      res.status(401).json({ valid: false, error: 'Unauthorized.' });
      return;
    }
    const { payload, timestamp, signature } = req.body ?? {};
    if (typeof payload !== 'string' || typeof signature !== 'string') {
      res.status(400).json({ valid: false, error: 'Payload and signature strings are required.' });
      return;
    }
    const tsNum = Number(timestamp);
    if (!Number.isFinite(tsNum) || tsNum <= 0) {
      res.status(400).json({ valid: false, error: 'Valid numeric timestamp is required.' });
      return;
    }

    const valid = verifyWebhookSignature(payload, tsNum, signature.trim(), WEBHOOK_SIGNING_SECRET);
    res.json({ valid });
  });

  // Vite middleware in development; static dist in production
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AegisPay Open-Source Gateway running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
