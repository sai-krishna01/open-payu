import { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Play,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import { merchantApiFetch, type LiveServerSessionSummary } from '../lib/consoleApi';
import { formatCurrency } from '../lib/paymentEngine';
import type { Currency, MerchantConfig } from '../types/gateway';

interface ZeroKeyIntegrationSectionProps {
  config: MerchantConfig;
  brandName: string;
  accentColor: string;
  currency: Currency;
  upiVpa: string;
  onServerSessionsChanged?: () => void;
}

type IntegrationTab = 'html' | 'js' | 'link' | 'mobile' | 'iframe' | 'bank';

interface AegisPayWindow {
  AegisPay?: {
    pay: (opts: {
      amount: number;
      currency?: string;
      description?: string;
      upiId?: string;
      merchantName?: string;
      accentColor?: string;
      returnUrl?: string;
      onSessionCreated?: (session: LiveServerSessionSummary) => void;
      onSuccess?: (receipt: { orderId?: string; utr?: string }) => void;
      onRejected?: (receipt: { orderId?: string; utr?: string }) => void;
      onClose?: () => void;
    }) => Promise<unknown>;
  };
}

interface WorkbenchEvent {
  id: string;
  time: string;
  type: 'info' | 'success' | 'error';
  message: string;
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeJs(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function generateSampleUtr(): string {
  return `4342${Math.floor(10000000 + Math.random() * 89999999)}`;
}

export function ZeroKeyIntegrationSection({
  config,
  brandName,
  accentColor,
  currency,
  upiVpa,
  onServerSessionsChanged,
}: ZeroKeyIntegrationSectionProps) {
  const [sampleAmount, setSampleAmount] = useState('499');
  const [sampleDesc, setSampleDesc] = useState('Pro Plan Access');
  const [buttonLabel, setButtonLabel] = useState('Pay ₹499 Now');
  const [returnUrl, setReturnUrl] = useState('');
  const [includeExplicitUpi, setIncludeExplicitUpi] = useState(false);

  const [activeTab, setActiveTab] = useState<IntegrationTab>('html');
  const [copiedKey, setCopiedKey] = useState('');
  const [launchingModal, setLaunchingModal] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');

  // Live End-to-End Developer Test Workbench state
  const [workbenchSession, setWorkbenchSession] = useState<LiveServerSessionSummary | null>(null);
  const [workbenchLoading, setWorkbenchLoading] = useState(false);
  const [workbenchSampleUtr, setWorkbenchSampleUtr] = useState(() => generateSampleUtr());
  const [workbenchBusy, setWorkbenchBusy] = useState(false);
  const [workbenchEvents, setWorkbenchEvents] = useState<WorkbenchEvent[]>([]);

  const liveOrigin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-gateway-host';

  const numericAmount = Math.max(1, Number(sampleAmount) || 499);
  const activeVpa = (upiVpa || config.upiVpa || 'merchant@okaxis').trim();
  const safeBrand = (brandName || config.brandName || 'AegisPay Commerce').trim();
  const safeDesc = sampleDesc.trim() || 'Online Payment';
  const safeLabel = buttonLabel.trim() || `Pay ${currency} ${numericAmount}`;
  const safeReturn = /^https?:\/\//i.test(returnUrl.trim()) ? returnUrl.trim() : '';

  function pushEvent(type: WorkbenchEvent['type'], message: string) {
    const time = new Date().toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setWorkbenchEvents((prev) => [
      { id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, time, type, message },
      ...prev.slice(0, 14),
    ]);
  }

  // Poll active workbench session every 2s & listen to real postMessage SDK callbacks from iframe
  useEffect(() => {
    if (!workbenchSession) return;
    const sessionId = workbenchSession.id;

    const handleMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const msg = event.data as {
        type?: string;
        sessionId?: string;
        receipt?: { orderId?: string; utr?: string; verifiedBy?: string };
      } | null;
      if (!msg || typeof msg !== 'object' || msg.sessionId !== sessionId) return;
      if (msg.type === 'aegispay:confirmed') {
        const msgText = `SDK onSuccess fired! Order ${msg.receipt?.orderId || workbenchSession.orderId} confirmed (UTR: ${msg.receipt?.utr || 'verified'}).`;
        setLiveStatus(msgText);
        pushEvent('success', msgText);
        onServerSessionsChanged?.();
      } else if (msg.type === 'aegispay:rejected') {
        const msgText = `SDK onRejected fired for ${msg.receipt?.orderId || workbenchSession.orderId}.`;
        setLiveStatus(msgText);
        pushEvent('error', msgText);
        onServerSessionsChanged?.();
      } else if (msg.type === 'aegispay:closed') {
        setWorkbenchSession(null);
      }
    };

    window.addEventListener('message', handleMessage);

    const pollId = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`);
        if (!res.ok) return;
        const latest = (await res.json()) as LiveServerSessionSummary;
        setWorkbenchSession((prev) => {
          if (
            prev &&
            prev.status !== 'PENDING_VERIFICATION' &&
            latest.status === 'PENDING_VERIFICATION'
          ) {
            pushEvent(
              'info',
              `Customer submitted UTR ${latest.submittedUtr} — awaiting bank credit match or manual approval.`
            );
            onServerSessionsChanged?.();
          }
          return latest;
        });
      } catch {
        // Ignore transient poll errors
      }
    }, 2000);

    return () => {
      window.removeEventListener('message', handleMessage);
      window.clearInterval(pollId);
    };
  }, [workbenchSession?.id]);

  const directCheckoutParams = new URLSearchParams({
    checkout: '1',
    amount: String(numericAmount),
    currency,
    desc: safeDesc,
  });
  if (includeExplicitUpi && activeVpa.includes('@')) {
    directCheckoutParams.set('upi', activeVpa);
    directCheckoutParams.set('merchant', safeBrand);
  }
  if (safeReturn) {
    directCheckoutParams.set('returnUrl', safeReturn);
  }
  const directCheckoutUrl = `${liveOrigin}/?${directCheckoutParams.toString()}`;
  const iframeCheckoutUrl = `${directCheckoutUrl}&embed=1`;

  const snippets: Record<IntegrationTab, string> = {
    html: `<!-- Works in ANY website (Plain HTML, WordPress, Webflow, Wix, Shopify) — ZERO API keys needed -->
<script src="${liveOrigin}/sdk/aegispay.js"></script>

<button
  type="button"
  data-aegispay-amount="${numericAmount}"
  data-aegispay-currency="${currency}"
  data-aegispay-description="${escapeAttr(safeDesc)}"${
    includeExplicitUpi
      ? `\n  data-aegispay-upi="${escapeAttr(activeVpa)}"\n  data-aegispay-merchant="${escapeAttr(safeBrand)}"`
      : ''
  }${safeReturn ? `\n  data-aegispay-return-url="${escapeAttr(safeReturn)}"` : ''}
>
  ${escapeAttr(safeLabel)}
</button>`,

    js: `<!-- Drop into Vanilla JS, React, Next.js, Vue, or Svelte — ZERO API keys & ZERO backend required -->
<script src="${liveOrigin}/sdk/aegispay.js"></script>
<script>
  // Call this inside any button onClick handler:
  async function startPayment() {
    await window.AegisPay.pay({
      amount: ${numericAmount},
      currency: '${currency}',
      description: '${escapeJs(safeDesc)}',${
        includeExplicitUpi
          ? `\n      upiId: '${escapeJs(activeVpa)}',\n      merchantName: '${escapeJs(safeBrand)}',`
          : ''
      }${safeReturn ? `\n      returnUrl: '${escapeJs(safeReturn)}',` : ''}
      onSuccess: (receipt) => {
        // Fired only after real bank alert match or merchant confirmation
        console.log('Verified payment!', receipt.orderId, receipt.utr);
      },
      onClose: () => {
        console.log('Checkout modal closed');
      }
    });
  }
</script>`,

    link: `# No code required — paste this instant link into WhatsApp, Email, Instagram Bio, or any <a href="...">:
${directCheckoutUrl}

# Example HTML Link:
<a href="${escapeAttr(directCheckoutUrl)}">${escapeAttr(safeLabel)}</a>`,

    mobile: `// Works in Flutter, React Native, Android (Chrome Custom Tabs), and iOS (SFSafariViewController)
// ZERO API keys required!

// Step 1: Create a server-verified checkout session directly from your mobile app:
const res = await fetch('${liveOrigin}/api/v1/public/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    amount: ${numericAmount},
    currency: '${currency}',
    description: '${escapeJs(safeDesc)}'${
      includeExplicitUpi ? `,\n    upiId: '${escapeJs(activeVpa)}'` : ''
    }
  })
});
const session = await res.json();

// Step 2: Open session.checkoutUrl in WebView / Custom Tabs (or launch session.upiUri in UPI apps):
//   WebView URL: session.checkoutUrl
//   Direct UPI Intent: session.upiUri

// Step 3: Poll verification status with ZERO keys until status === 'CONFIRMED':
const check = await fetch('${liveOrigin}/api/v1/sessions/' + session.id);
const status = await check.json(); // 'OPEN' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'REJECTED'`,

    iframe: `<!-- Embed verified checkout directly inline on any checkout page (ZERO API keys) -->
<iframe
  src="${escapeAttr(iframeCheckoutUrl)}"
  title="AegisPay Verified Checkout"
  style="width: 100%; max-width: 520px; height: 680px; border: 1px solid #e2e8f0; border-radius: 12px;"
  allow="clipboard-write"
></iframe>`,

    bank: `# Optional: Auto-confirm zero-key website payments automatically when your bank credits arrive
# Forward bank credit SMS/Email notifications (Android SMS Forwarder / Tasker / MacroDroid):
curl -X POST ${liveOrigin}/api/v1/bank-alerts/ingest \\
  -H "X-AegisPay-Bridge-Secret: YOUR_BANK_BRIDGE_SECRET" \\
  -H "Content-Type: application/json" \\
  -d '{
    "rawText": "Rs. ${numericAmount}.00 credited to a/c XX2041 via UPI Ref No 434298765432"
  }'

# Or confirm manually in Receive Money -> Live Verified Payment Sessions (zero setup required).`,
  };

  function copyText(text: string, id: string) {
    void navigator.clipboard.writeText(text);
    setCopiedKey(id);
    window.setTimeout(() => setCopiedKey(''), 1800);
  }

  async function handleStartSplitWorkbench() {
    setWorkbenchLoading(true);
    setLiveStatus('');
    try {
      // Zero-API-key public checkout creation — identical to what any external website runs
      const res = await fetch('/api/v1/public/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          amount: numericAmount,
          currency,
          description: safeDesc,
          upiId: includeExplicitUpi ? activeVpa : '',
          merchantName: safeBrand,
          accentColor,
          returnUrl: safeReturn,
        }),
      });
      const session = (await res.json()) as LiveServerSessionSummary & { error?: string };
      if (!res.ok || !session.id) {
        setLiveStatus(session.error || 'Could not start live test checkout session.');
        return;
      }
      const freshUtr = generateSampleUtr();
      setWorkbenchSampleUtr(freshUtr);
      setWorkbenchSession(session);
      setWorkbenchEvents([
        {
          id: `init_${Date.now()}`,
          time: new Date().toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
          type: 'info',
          message: `Zero-key session ${session.id} (${session.orderId}) created via POST /api/v1/public/checkout.`,
        },
      ]);
      onServerSessionsChanged?.();
    } catch {
      setLiveStatus('Network error while starting live test workbench.');
    } finally {
      setWorkbenchLoading(false);
    }
  }

  async function handleWorkbenchBankSms() {
    if (!workbenchSession) return;
    setWorkbenchBusy(true);
    try {
      const targetUtr = workbenchSession.submittedUtr || workbenchSampleUtr;
      const prefix =
        workbenchSession.currency === 'USD'
          ? 'USD '
          : workbenchSession.currency === 'EUR'
            ? 'EUR '
            : 'Rs. ';
      const sms = `${prefix}${workbenchSession.amount.toFixed(2)} credited to a/c XX2041 via UPI Ref No ${targetUtr}`;
      const res = await merchantApiFetch('/api/v1/bank-alerts/ingest', {
        method: 'POST',
        body: JSON.stringify({ rawText: sms }),
      });
      const data = (await res.json()) as {
        matched?: boolean;
        confirmedSession?: LiveServerSessionSummary | null;
        error?: string;
      };
      if (!res.ok) {
        pushEvent('error', data.error || 'Bank alert ingest failed.');
        return;
      }
      if (data.matched && data.confirmedSession) {
        setWorkbenchSession(data.confirmedSession);
        pushEvent(
          'success',
          `Bank SMS matched (${prefix}${workbenchSession.amount.toFixed(2)} · UTR ${targetUtr}) -> Session auto-confirmed!`
        );
      } else {
        pushEvent(
          'info',
          `Bank SMS pre-logged for UTR ${targetUtr}. Now submit ${targetUtr} in the left checkout to see instant auto-confirmation!`
        );
      }
      onServerSessionsChanged?.();
    } finally {
      setWorkbenchBusy(false);
    }
  }

  async function handleWorkbenchManualAction(action: 'confirm' | 'reject') {
    if (!workbenchSession) return;
    setWorkbenchBusy(true);
    try {
      const res = await merchantApiFetch(
        `/api/v1/sessions/${encodeURIComponent(workbenchSession.id)}/${action}`,
        {
          method: 'POST',
          body: JSON.stringify({
            utr: workbenchSession.submittedUtr || workbenchSampleUtr,
          }),
        }
      );
      const data = (await res.json()) as {
        session?: LiveServerSessionSummary;
        error?: string;
      };
      if (!res.ok || !data.session) {
        pushEvent('error', data.error || `Could not ${action} session.`);
        return;
      }
      setWorkbenchSession(data.session);
      pushEvent(
        action === 'confirm' ? 'success' : 'error',
        action === 'confirm'
          ? `Merchant manually confirmed ${data.session.orderId}.`
          : `Merchant rejected ${data.session.orderId}.`
      );
      onServerSessionsChanged?.();
    } finally {
      setWorkbenchBusy(false);
    }
  }

  async function handleTestZeroKeyModal() {
    setLaunchingModal(true);
    setLiveStatus('');
    try {
      await new Promise<void>((resolve, reject) => {
        const win = window as unknown as AegisPayWindow;
        if (win.AegisPay && typeof win.AegisPay.pay === 'function') {
          resolve();
          return;
        }
        const script = document.createElement('script');
        script.src = '/sdk/aegispay.js';
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => reject(new Error('Could not load /sdk/aegispay.js'));
        document.head.appendChild(script);
      });

      const win = window as unknown as AegisPayWindow;
      await win.AegisPay?.pay({
        amount: numericAmount,
        currency,
        description: safeDesc,
        upiId: includeExplicitUpi ? activeVpa : undefined,
        merchantName: safeBrand,
        accentColor,
        returnUrl: safeReturn || undefined,
        onSessionCreated: (created) => {
          onServerSessionsChanged?.();
          setLiveStatus(
            `Zero-key modal opened for ${created.orderId} (${created.id}). Use "Test End-to-End Flow" to trigger Bank SMS auto-confirmation side-by-side.`
          );
        },
        onSuccess: (receipt) => {
          setLiveStatus(
            `Zero-key checkout confirmed! Order ${receipt.orderId || 'verified'} · Bank UTR: ${receipt.utr || 'confirmed'}.`
          );
          onServerSessionsChanged?.();
        },
        onClose: () => {
          setLiveStatus((prev) => prev || 'Zero-key checkout modal closed.');
        },
      });
    } catch (err) {
      setLiveStatus(
        err instanceof Error ? err.message : 'Unable to start zero-key checkout modal.'
      );
    } finally {
      setLaunchingModal(false);
    }
  }

  return (
    <section
      aria-label="Zero-key website and app integration builder"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Header */}
      <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-slate-900">
            Integrate Into Any Website or App — Zero API Keys Required
          </h2>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            Copy and paste into plain HTML, React, Next.js, WordPress, Shopify, or Android/iOS/Flutter apps with no API keys, no secret tokens, and no backend server. Payments settle directly to{' '}
            <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
              {activeVpa}
            </code>
            .
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={workbenchLoading}
            onClick={() => void handleStartSplitWorkbench()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
          >
            <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
            {workbenchLoading ? 'Starting Tester...' : 'Test End-to-End Payment'}
          </button>
          <button
            type="button"
            disabled={launchingModal}
            onClick={() => void handleTestZeroKeyModal()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {launchingModal ? 'Opening Modal...' : 'Test Popup Modal'}
          </button>
          <a
            href="/demo-store.html"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
            Live HTML Demo Store
          </a>
        </div>
      </div>

      {/* Interactive Side-by-Side End-to-End Verification Workbench */}
      {workbenchSession && (
        <div className="p-6 bg-slate-50 border-b border-slate-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Interactive End-to-End Verification Tester ({workbenchSession.orderId})
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Submit a 12-digit UTR in the buyer checkout on the left, then trigger a real Bank Credit SMS or Manual Approval on the right to watch live confirmation and SDK callbacks fire.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleStartSplitWorkbench()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                New Test Session
              </button>
              <button
                type="button"
                onClick={() => setWorkbenchSession(null)}
                aria-label="Close live test workbench"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                Close
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Left: Real Zero-Key Embedded Checkout Iframe */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-4 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between text-[11px] font-mono text-slate-600">
                <span>Buyer Checkout Preview (Zero API Keys)</span>
                <span>{workbenchSession.id}</span>
              </div>
              <iframe
                key={workbenchSession.id}
                src={`/?session=${encodeURIComponent(workbenchSession.id)}&embed=1`}
                title="AegisPay Live End-to-End Test Checkout"
                className="w-full h-[560px] border-0"
                allow="clipboard-write"
              />
            </div>

            {/* Right: Live Server Verification Triggers & SDK Event Log */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                  <span className="text-xs font-semibold text-slate-900">
                    Real-Time Server Verification State
                  </span>
                  <span
                    className={`text-xs font-mono font-semibold ${
                      workbenchSession.status === 'CONFIRMED'
                        ? 'text-emerald-700'
                        : workbenchSession.status === 'PENDING_VERIFICATION'
                          ? 'text-amber-700'
                          : workbenchSession.status === 'REJECTED'
                            ? 'text-red-700'
                            : 'text-slate-600'
                    }`}
                  >
                    {workbenchSession.status}
                  </span>
                </div>

                <dl className="divide-y divide-slate-100 text-xs">
                  <div className="py-1.5 flex justify-between gap-3">
                    <dt className="text-slate-500">Server-Locked Amount</dt>
                    <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                      {formatCurrency(workbenchSession.amount, workbenchSession.currency)}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-3">
                    <dt className="text-slate-500">Submitted Buyer UTR</dt>
                    <dd className="font-mono font-semibold text-slate-900">
                      {workbenchSession.submittedUtr || 'Waiting for buyer...'}
                    </dd>
                  </div>
                  <div className="py-1.5 flex justify-between gap-3 items-center">
                    <dt className="text-slate-500">Sample Test UTR</dt>
                    <dd className="flex items-center gap-1.5 font-mono text-slate-800">
                      <span>{workbenchSampleUtr}</span>
                      <button
                        type="button"
                        onClick={() => copyText(workbenchSampleUtr, 'sample-utr')}
                        className="px-2 py-0.5 text-[11px] border border-slate-200 rounded hover:bg-slate-50"
                      >
                        {copiedKey === 'sample-utr' ? 'Copied' : 'Copy'}
                      </button>
                    </dd>
                  </div>
                </dl>

                {workbenchSession.status !== 'CONFIRMED' &&
                  workbenchSession.status !== 'REJECTED' && (
                    <div className="pt-2 space-y-2">
                      <button
                        type="button"
                        disabled={workbenchBusy}
                        onClick={() => void handleWorkbenchBankSms()}
                        className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                        {workbenchBusy
                          ? 'Matching Bank Credit...'
                          : workbenchSession.submittedUtr
                            ? `Send Matching Bank SMS (UTR ${workbenchSession.submittedUtr})`
                            : `Pre-Log Bank SMS (UTR ${workbenchSampleUtr})`}
                      </button>

                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={workbenchBusy}
                          onClick={() => void handleWorkbenchManualAction('confirm')}
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Manual Confirm
                        </button>
                        <button
                          type="button"
                          disabled={workbenchBusy}
                          onClick={() => void handleWorkbenchManualAction('reject')}
                          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          Reject Payment
                        </button>
                      </div>
                    </div>
                  )}
              </div>

              {/* Live SDK Event Stream */}
              <div className="bg-slate-950 text-slate-100 rounded-xl p-4 space-y-2">
                <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Live Verification &amp; SDK Callback Log
                </p>
                <div className="space-y-1.5 max-h-56 overflow-y-auto font-mono text-[11px] leading-relaxed">
                  {workbenchEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className={
                        ev.type === 'success'
                          ? 'text-emerald-400'
                          : ev.type === 'error'
                            ? 'text-red-400'
                            : 'text-slate-300'
                      }
                    >
                      <span className="text-slate-500">[{ev.time}]</span> {ev.message}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Live Snippet Configurator Inputs */}
      <div className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <label htmlFor="zk-amount" className="block text-xs font-medium text-slate-700 mb-1">
              Amount ({currency})
            </label>
            <input
              id="zk-amount"
              type="number"
              min="1"
              max="1000000"
              value={sampleAmount}
              onChange={(e) => {
                setSampleAmount(e.target.value);
                setButtonLabel(
                  `Pay ${currency === 'INR' ? '₹' : currency === 'USD' ? '$' : '€'}${e.target.value || '0'} Now`
                );
              }}
              className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="zk-desc" className="block text-xs font-medium text-slate-700 mb-1">
              Product / Order Description
            </label>
            <input
              id="zk-desc"
              type="text"
              maxLength={100}
              value={sampleDesc}
              onChange={(e) => setSampleDesc(e.target.value)}
              className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="zk-label" className="block text-xs font-medium text-slate-700 mb-1">
              Button Label
            </label>
            <input
              id="zk-label"
              type="text"
              maxLength={60}
              value={buttonLabel}
              onChange={(e) => setButtonLabel(e.target.value)}
              className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="zk-return" className="block text-xs font-medium text-slate-700 mb-1">
              Thank-You Return URL (Optional)
            </label>
            <input
              id="zk-return"
              type="url"
              value={returnUrl}
              onChange={(e) => setReturnUrl(e.target.value)}
              placeholder="https://yoursite.com/thank-you"
              className="w-full h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>
        </div>

        <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
          <input
            type="checkbox"
            checked={includeExplicitUpi}
            onChange={(e) => setIncludeExplicitUpi(e.target.checked)}
            className="accent-blue-700"
          />
          <span>
            Include explicit UPI ID (<span className="font-mono text-slate-800">{activeVpa}</span>) inside the snippet (useful if hosting multiple stores on one gateway)
          </span>
        </label>
      </div>

      {/* Platform Tabs + Copy Button */}
      <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          {(
            [
              { id: 'html', label: 'HTML Button (0 JS)' },
              { id: 'js', label: 'JS / React / Next.js' },
              { id: 'link', label: 'Direct Link' },
              { id: 'mobile', label: 'Mobile App' },
              { id: 'iframe', label: 'Inline Iframe' },
              { id: 'bank', label: 'Auto-Verify SMS' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => copyText(snippets[activeTab], `zk-${activeTab}`)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
        >
          {copiedKey === `zk-${activeTab}` ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              Copy Snippet
            </>
          )}
        </button>
      </div>

      {liveStatus && (
        <div className="px-6 py-2.5 bg-emerald-50 border-b border-emerald-200 text-xs font-medium text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{liveStatus}</span>
        </div>
      )}

      {/* Code Display */}
      <pre className="p-5 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
        <code>{snippets[activeTab]}</code>
      </pre>

      {/* How Zero-Key Security Works */}
      <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold text-slate-900">1. Zero Keys in Frontend Code</p>
            <p className="mt-0.5 leading-relaxed">
              Your site simply starts a checkout session via <code className="font-mono">/sdk/aegispay.js</code> — no secret keys to leak or manage.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold text-slate-900">2. Direct-to-Bank Settlement</p>
            <p className="mt-0.5 leading-relaxed">
              Funds move straight to your saved UPI ID or bank account with 0% gateway fees and unique UTR anti-replay checks.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-semibold text-slate-900">3. Tamper-Proof Confirmation</p>
            <p className="mt-0.5 leading-relaxed">
              Buyers can never self-confirm orders. Only a real bank credit alert match or your confirmation in Receive Money marks a payment confirmed.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
