import { useEffect, useState } from 'react';
import { CheckCircle2, Lock, Send, ShieldCheck, XCircle } from 'lucide-react';
import { getConsoleBootstrap, merchantApiFetch, type ConsoleBootstrapInfo } from '../lib/consoleApi';
import { validateWebhookUrlSafe } from '../lib/securityEngine';
import type { Currency, MerchantConfig, PaymentMethod, WebhookDelivery } from '../types/gateway';
import { formatShortDate, methodLabel } from './StatusText';
import { ZeroKeyIntegrationSection } from './ZeroKeyIntegrationSection';

interface DevelopersBrandingViewProps {
  config: MerchantConfig;
  webhooks: WebhookDelivery[];
  onSaveConfig: (next: MerchantConfig) => Promise<void>;
  onRecordWebhook: (delivery: WebhookDelivery) => Promise<void>;
  onServerSessionsChanged?: () => void;
}

const ALL_METHODS: PaymentMethod[] = ['CARD', 'UPI', 'NETBANKING', 'WALLET', 'COD'];
const ACCENT_PRESETS = ['#1D4ED8', '#0F172A', '#047857', '#B45309', '#4338CA'];

export function DevelopersBrandingView({
  config,
  webhooks,
  onSaveConfig,
  onRecordWebhook,
  onServerSessionsChanged,
}: DevelopersBrandingViewProps) {
  const [brandName, setBrandName] = useState(config.brandName);
  const [supportEmail, setSupportEmail] = useState(config.supportEmail);
  const [accentColor, setAccentColor] = useState(config.accentColor);
  const [currency, setCurrency] = useState<Currency>(config.currency);
  const [upiVpa, setUpiVpa] = useState(config.upiVpa);
  const [webhookUrl, setWebhookUrl] = useState(config.webhookUrl);
  const [enabledMethods, setEnabledMethods] = useState<PaymentMethod[]>(config.enabledMethods);

  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);

  // Server-side secret vault status (non-secret booleans only — never returns keys or tokens)
  const [vaultStatus, setVaultStatus] = useState<ConsoleBootstrapInfo | null>(null);

  // Webhook testing & HMAC verification
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [verifyPayload, setVerifyPayload] = useState('');
  const [verifyTimestamp, setVerifyTimestamp] = useState('');
  const [verifySignature, setVerifySignature] = useState('');
  const [verifyResult, setVerifyResult] = useState<'IDLE' | 'VALID' | 'INVALID'>('IDLE');

  useEffect(() => {
    let cancelled = false;
    void getConsoleBootstrap().then((info) => {
      if (!cancelled) setVaultStatus(info);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function toggleMethod(method: PaymentMethod) {
    setEnabledMethods((prev) => {
      if (prev.includes(method)) {
        if (prev.length === 1) return prev; // Keep at least 1 active rail
        return prev.filter((m) => m !== method);
      }
      return [...prev, method];
    });
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaveError('');
    setSaveMessage('');

    const urlCheck = validateWebhookUrlSafe(webhookUrl);
    if (!urlCheck.valid) {
      setSaveError(urlCheck.reason || 'Invalid webhook URL.');
      return;
    }

    if (!/^#[0-9a-fA-F]{6}$/.test(accentColor)) {
      setSaveError('Accent color must be a valid 6-digit hex code (e.g. #1D4ED8).');
      return;
    }

    setSaving(true);
    try {
      await onSaveConfig({
        ...config,
        brandName: brandName.trim() || 'AegisPay Commerce',
        supportEmail: supportEmail.trim() || 'payments@aegispay.example',
        accentColor,
        currency,
        upiVpa: upiVpa.trim() || 'merchant@upi',
        webhookUrl: webhookUrl.trim(),
        enabledMethods,
        updatedAt: new Date().toISOString(),
      });
      setSaveMessage('White-label branding, rails, and webhook endpoint saved.');
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTestWebhook() {
    setSaveError('');
    const check = validateWebhookUrlSafe(webhookUrl);
    if (!check.valid) {
      setSaveError(check.reason || 'Webhook endpoint blocked by security policy.');
      return;
    }

    setTestingWebhook(true);
    try {
      const res = await merchantApiFetch('/api/gateway/webhooks/sign', {
        method: 'POST',
        body: JSON.stringify({
          endpoint: webhookUrl || 'https://webhooks.aegispay.example/v1/events',
          event: 'payment.captured',
          payload: {
            orderId: 'ORD_TEST_HOOK',
            amount: 4999,
            currency,
            method: 'CARD',
            brand: brandName,
          },
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        deliveryId?: string;
        timestamp?: number;
        signature?: string;
        payload?: string;
        httpCode?: number;
      };
      if (!res.ok || !json.signature || !json.payload || !json.deliveryId) {
        setSaveError(json.error || 'Could not sign webhook.');
        return;
      }

      setVerifyPayload(json.payload);
      setVerifyTimestamp(String(json.timestamp));
      setVerifySignature(json.signature);
      setVerifyResult('IDLE');

      await onRecordWebhook({
        id: json.deliveryId,
        ownerId: config.ownerId,
        transactionId: 'tx_test_webhook',
        event: 'payment.captured',
        endpoint: webhookUrl || 'https://webhooks.aegispay.example/v1/events',
        signature: json.signature,
        status: 'SIMULATED',
        httpCode: json.httpCode || 200,
        payloadSummary: json.payload.slice(0, 950),
        createdAt: new Date().toISOString(),
      });
    } finally {
      setTestingWebhook(false);
    }
  }

  async function handleVerifySignature(e: React.FormEvent) {
    e.preventDefault();
    const res = await merchantApiFetch('/api/gateway/webhooks/verify', {
      method: 'POST',
      body: JSON.stringify({
        payload: verifyPayload,
        timestamp: Number(verifyTimestamp),
        signature: verifySignature,
      }),
    });
    const json = (await res.json()) as { valid?: boolean };
    setVerifyResult(json.valid ? 'VALID' : 'INVALID');
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
          Developers &amp; Zero-Key Integration
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Add AegisPay to any website, store, or mobile app without API keys, customize checkout branding, and optionally verify HMAC-SHA256 webhooks.
        </p>
      </div>

      {/* Primary Zero-API-Key Universal Integration Builder */}
      <ZeroKeyIntegrationSection
        config={config}
        brandName={brandName}
        accentColor={accentColor}
        currency={currency}
        upiVpa={upiVpa}
        onServerSessionsChanged={onServerSessionsChanged}
      />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* White-Label Branding & Payment Rails */}
        <form
          onSubmit={handleSaveSettings}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">
              White-Label Branding & Payment Rails
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Immediately updates your Hosted Checkout Portal appearance and active payment options.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="brand-name-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                Merchant Brand Name
              </label>
              <input
                id="brand-name-input"
                type="text"
                maxLength={80}
                value={brandName}
                onChange={(e) => setBrandName(e.target.value)}
                className="w-full h-9 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="support-email-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                Support Email
              </label>
              <input
                id="support-email-input"
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                className="w-full h-9 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="upi-vpa-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                Merchant UPI VPA Handle
              </label>
              <input
                id="upi-vpa-input"
                type="text"
                value={upiVpa}
                onChange={(e) => setUpiVpa(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="default-currency-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                Default Settlement Currency
              </label>
              <select
                id="default-currency-select"
                value={currency}
                onChange={(e) => setCurrency(e.target.value as Currency)}
                className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="INR">INR (Indian Rupee)</option>
                <option value="USD">USD (US Dollar)</option>
                <option value="EUR">EUR (Euro)</option>
              </select>
            </div>
          </div>

          {/* Accent Color */}
          <div className="space-y-2">
            <label htmlFor="accent-hex-input" className="block text-xs font-medium text-slate-700">
              Checkout Accent Color
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <input
                id="accent-hex-input"
                type="text"
                maxLength={7}
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                className="w-28 h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="flex items-center gap-2">
                {ACCENT_PRESETS.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Select accent color ${hex}`}
                    onClick={() => setAccentColor(hex)}
                    className={`w-7 h-7 rounded-md border ${
                      accentColor.toLowerCase() === hex.toLowerCase()
                        ? 'ring-2 ring-offset-1 ring-slate-900 border-white'
                        : 'border-slate-200'
                    }`}
                    style={{ backgroundColor: hex }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Enabled Payment Rails */}
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium text-slate-700">Enabled Payment Methods</legend>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
              {ALL_METHODS.map((method) => {
                const active = enabledMethods.includes(method);
                return (
                  <label
                    key={method}
                    className={`flex items-center gap-2 px-3 py-2 border rounded-lg cursor-pointer text-xs font-medium transition-colors ${
                      active
                        ? 'border-blue-600 bg-blue-50/40 text-slate-900'
                        : 'border-slate-200 text-slate-500 hover:bg-slate-50'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      onChange={() => toggleMethod(method)}
                      className="accent-blue-700"
                    />
                    <span>{methodLabel(method)}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>

          {/* Webhook Endpoint */}
          <div>
            <label htmlFor="webhook-url-input" className="block text-xs font-medium text-slate-700 mb-1.5">
              Webhook Callback URL (HTTPS public endpoint only)
            </label>
            <input
              id="webhook-url-input"
              type="url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://api.yourstore.com/webhooks/aegispay"
              className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          {saveError && (
            <p role="alert" className="text-xs font-medium text-red-700">
              {saveError}
            </p>
          )}

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
            <span className="text-xs font-medium text-emerald-700">{saveMessage}</span>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              {saving ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>

        {/* Right Column: Server-Only Secret Vault Status & HMAC Signature Verifier */}
        <div className="lg:col-span-5 space-y-6">
          {/* Self-Hosted Zero-Key Security Boundary */}
          <section
            aria-label="Zero-key self-hosted security architecture"
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
              <Lock className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">Zero-Key Self-Hosted Vault</h2>
                <p className="text-[11px] text-slate-500">
                  Runs completely standalone with zero external API keys, Firebase credentials, or third-party secrets.
                </p>
              </div>
            </div>

            <dl className="divide-y divide-slate-100 text-xs">
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-slate-600">Website &amp; App Checkout</dt>
                <dd className="font-mono font-medium text-emerald-700">Zero-Key Public SDK</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-slate-600">Gateway Persistence</dt>
                <dd className="font-mono text-emerald-700">Self-Hosted Disk Store</dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-slate-600">Receipt &amp; Webhook Signing</dt>
                <dd className="font-mono text-slate-800">
                  {vaultStatus?.webhookSecretConfigured
                    ? 'Auto-Managed Server Key'
                    : 'Auto-Managed Server Key'}
                </dd>
              </div>
              <div className="py-2.5 flex items-center justify-between gap-3">
                <dt className="text-slate-600">Bank SMS Auto-Verify</dt>
                <dd className="font-mono text-emerald-700">Personal Zero-Key Hook</dd>
              </div>
            </dl>

            <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
              Signing keys are automatically generated and stored strictly inside server-side storage. Clients verify payment confirmations through the public proof-check endpoint without ever holding a secret.
            </p>
          </section>

          {/* HMAC-SHA256 Webhook Tester & Verifier */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-slate-700" aria-hidden="true" />
                <h2 className="text-base font-semibold text-slate-900">HMAC-SHA256 Verifier</h2>
              </div>
              <button
                type="button"
                disabled={testingWebhook}
                onClick={() => void handleSendTestWebhook()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <Send className="w-3 h-3" aria-hidden="true" />
                {testingWebhook ? 'Signing...' : 'Sign Test Event'}
              </button>
            </div>

            <form onSubmit={handleVerifySignature} className="space-y-3">
              <div>
                <label htmlFor="verify-ts" className="block text-xs font-medium text-slate-700 mb-1">
                  X-AegisPay-Timestamp
                </label>
                <input
                  id="verify-ts"
                  type="text"
                  value={verifyTimestamp}
                  onChange={(e) => setVerifyTimestamp(e.target.value)}
                  placeholder="Click 'Sign Test Event' to populate"
                  className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="verify-sig" className="block text-xs font-medium text-slate-700 mb-1">
                  X-AegisPay-Signature
                </label>
                <input
                  id="verify-sig"
                  type="text"
                  value={verifySignature}
                  onChange={(e) => setVerifySignature(e.target.value)}
                  placeholder="sha256=..."
                  className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div>
                <label htmlFor="verify-payload" className="block text-xs font-medium text-slate-700 mb-1">
                  Raw JSON Payload
                </label>
                <textarea
                  id="verify-payload"
                  rows={3}
                  value={verifyPayload}
                  onChange={(e) => setVerifyPayload(e.target.value)}
                  placeholder='{"event":"payment.captured",...}'
                  className="w-full p-2.5 text-xs font-mono border border-slate-200 rounded-lg"
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <div className="text-xs font-medium">
                  {verifyResult === 'VALID' && (
                    <span className="inline-flex items-center gap-1.5 text-emerald-700">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Timing-safe HMAC signature verified
                    </span>
                  )}
                  {verifyResult === 'INVALID' && (
                    <span className="inline-flex items-center gap-1.5 text-red-700">
                      <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                      Signature mismatch or tampered payload
                    </span>
                  )}
                </div>

                <button
                  type="submit"
                  disabled={!verifyPayload || !verifySignature}
                  className="px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  Verify Signature
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>

      {/* Production Hosting & Deployment Readiness */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="pb-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Production Hosting &amp; Deployment (Zero Env Keys Required)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Deploy directly to Cloud Run, Render, Railway, Fly.io, Docker, or any Node.js 22+ VPS with zero third-party keys.
            </p>
          </div>
          <span className="text-xs font-mono font-medium text-emerald-700">
            Health Check: GET /healthz
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <p className="font-semibold text-slate-900">1. Build &amp; Start Commands</p>
            <code className="block font-mono text-[11px] text-slate-800">
              npm run build
            </code>
            <code className="block font-mono text-[11px] text-slate-800">
              NODE_ENV=production npm start
            </code>
            <p className="text-[11px] text-slate-500">
              Runs natively via <code className="font-mono">node server.ts</code> on Node 22+ and binds <code className="font-mono">$PORT</code> automatically.
            </p>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <p className="font-semibold text-slate-900">2. Docker &amp; Persistent Disk</p>
            <code className="block font-mono text-[11px] text-slate-800">
              docker build -t aegispay .
            </code>
            <code className="block font-mono text-[11px] text-slate-800">
              docker run -p 3000:3000 -v aegisdata:/app/data aegispay
            </code>
            <p className="text-[11px] text-slate-500">
              Mount <code className="font-mono">/app/data</code> (or set <code className="font-mono">DATA_DIR</code>) to keep sessions, receipts, and settings across redeploys.
            </p>
          </div>

          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <p className="font-semibold text-slate-900">3. Live Auto-Capture Setup</p>
            <p className="text-[11px] text-slate-600 leading-relaxed">
              Copy your personal Bank Alert Forwarder URL from <strong>Receive Money</strong> into Gmail Apps Script (bank email alerts, zero phone permissions) or a Notification-Access-only forwarder (keep Android Accessibility Service OFF so UPI apps never show a security warning).
            </p>
          </div>
        </div>
      </section>

      {/* Signed Webhook Outbox Log */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">Signed Webhook Delivery Outbox</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Immutable audit log of HMAC-SHA256 signed gateway event deliveries.
          </p>
        </div>

        {webhooks.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No webhook deliveries logged yet. Complete a checkout or sign a test event above.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-6 pr-4">Delivery & Event</th>
                  <th className="py-3 px-4">Endpoint</th>
                  <th className="py-3 px-4">HMAC Signature</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 pl-4 pr-6 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {webhooks.map((wh) => (
                  <tr key={wh.id} className="hover:bg-slate-50/80">
                    <td className="py-3 pl-6 pr-4 font-mono">
                      <div className="font-medium text-slate-900">{wh.event}</div>
                      <div className="text-slate-500">{wh.id}</div>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600 truncate max-w-[220px]">
                      {wh.endpoint || 'No endpoint'}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-600">
                      {wh.signature.slice(0, 26)}...
                    </td>
                    <td className="py-3 px-4 font-mono text-emerald-700">
                      {wh.status} · HTTP {wh.httpCode}
                    </td>
                    <td className="py-3 pl-4 pr-6 text-right text-slate-500 tabular-nums whitespace-nowrap">
                      {formatShortDate(wh.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
