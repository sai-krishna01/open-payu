import { useEffect, useState } from 'react';
import {
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Lock,
  Play,
  RefreshCw,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Terminal,
  X,
  XCircle,
  Zap,
} from 'lucide-react';
import {
  getPersonalBankHook,
  merchantApiFetch,
  type LiveServerSessionSummary,
} from '../lib/consoleApi';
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

type IntegrationTab = 'shop' | 'html' | 'js' | 'mobile' | 'backend' | 'link' | 'bank';

interface AegisPayWindow {
  AegisPay?: {
    pay: (opts: {
      amount?: number;
      items?: { name: string; price: number; quantity?: number }[];
      currency?: string;
      description?: string;
      upiId?: string;
      merchantName?: string;
      accentColor?: string;
      returnUrl?: string;
      autoClose?: boolean;
      onSessionCreated?: (session: LiveServerSessionSummary) => void;
      onSuccess?: (receipt: { orderId?: string; utr?: string; verifiedBy?: string }) => void;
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

const PLATFORM_TABS: { id: IntegrationTab; label: string }[] = [
  { id: 'shop', label: 'Shopping & Cart' },
  { id: 'html', label: 'HTML / No-Code' },
  { id: 'js', label: 'React / Next.js' },
  { id: 'mobile', label: 'Mobile Apps' },
  { id: 'backend', label: 'Backend API' },
  { id: 'link', label: 'Links & Iframe' },
  { id: 'bank', label: 'Auto-Verify SMS' },
];

const TAB_GUIDANCE: Record<
  IntegrationTab,
  { title: string; summary: string; keyRequirement: string }
> = {
  shop: {
    title: 'Online Stores, Carts, Food Delivery, Ticket Bookings & Marketplaces',
    summary:
      'Pass your cart line items directly to AegisPay.pay({ items }). The SDK totals the cart, opens a secure checkout modal, listens via real-time SSE, and triggers onSuccess or redirects to returnUrl automatically once paid.',
    keyRequirement: 'Zero API keys in frontend',
  },
  html: {
    title: 'Plain HTML, WordPress, WooCommerce, Shopify, Webflow, Wix & Squarespace',
    summary:
      'Add one <script> tag and data-aegispay-* attributes to any button. Works without writing JavaScript, without exposing secrets, and without running a backend.',
    keyRequirement: 'Zero API keys · Zero JS',
  },
  js: {
    title: 'React, Next.js, Vue, Svelte, Angular & Single-Page Apps',
    summary:
      'Trigger checkout from any click handler with AegisPay.pay() and optionally monitor real-time server events with AegisPay.watchSession().',
    keyRequirement: 'Zero API keys in client bundle',
  },
  mobile: {
    title: 'Flutter, React Native, Android (Chrome Custom Tabs) & iOS (SafariViewController)',
    summary:
      'Create a server-locked checkout session via POST /api/v1/public/checkout, launch session.upiUri or session.checkoutUrl, and subscribe to real-time SSE or status polling.',
    keyRequirement: 'Zero secrets embedded in APK / IPA',
  },
  backend: {
    title: 'Custom Backends, Subscriptions, SaaS & Order Fulfillment Servers',
    summary:
      'Create server-locked checkout sessions via POST /api/v1/public/checkout and cryptographically verify official payment receipts via POST /api/v1/receipts/verify — with zero API keys or webhook secrets to manage.',
    keyRequirement: 'Zero API keys · Zero secrets',
  },
  link: {
    title: 'WhatsApp, Email Invoices, Instagram Bio, Telegram & Inline Checkout Iframes',
    summary:
      'Share an instant zero-key checkout link or embed the verified checkout page directly inside your existing checkout layout.',
    keyRequirement: 'Zero API keys · No build step',
  },
  bank: {
    title: 'Automatic Real-Time Payment Completion (Bank Credit SMS & Email Forwarding)',
    summary:
      'Forward real bank credit SMS/email notifications directly to your personal zero-key forwarder URL. Matching UTR, Order ID, or unambiguous exact amount auto-confirms open buyer checkouts instantly via SSE.',
    keyRequirement: 'Zero secret headers · Personal hook URL',
  },
};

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

function formatVerificationBadge(source?: LiveServerSessionSummary['verifiedBy']): string {
  if (source === 'BANK_ALERT_MATCH') return 'Auto-Verified (Bank UTR)';
  if (source === 'BANK_ALERT_ORDER_MATCH') return 'Auto-Verified (Bank Order ID)';
  if (source === 'BANK_ALERT_AMOUNT_MATCH') return 'Auto-Verified (Bank Amount)';
  if (source === 'SANDBOX_AUTO_CAPTURE') return 'Auto-Captured (Sandbox)';
  if (source === 'MERCHANT_MANUAL') return 'Confirmed (Merchant)';
  return 'Verified';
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

  const [activeTab, setActiveTab] = useState<IntegrationTab>('shop');
  const [copiedKey, setCopiedKey] = useState('');
  const [launchingModal, setLaunchingModal] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');

  // Live End-to-End Developer Test Workbench state
  const [workbenchSession, setWorkbenchSession] = useState<LiveServerSessionSummary | null>(null);
  const [workbenchLoading, setWorkbenchLoading] = useState(false);
  const [workbenchSampleUtr, setWorkbenchSampleUtr] = useState(() => generateSampleUtr());
  const [workbenchBusy, setWorkbenchBusy] = useState(false);
  const [workbenchEvents, setWorkbenchEvents] = useState<WorkbenchEvent[]>([]);
  const [personalHookUrl, setPersonalHookUrl] = useState('');

  useEffect(() => {
    let cancelled = false;
    void getPersonalBankHook().then((info) => {
      if (!cancelled && info?.hookUrl) {
        setPersonalHookUrl(info.hookUrl);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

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

  // Real-time SSE + fallback polling + postMessage SDK callbacks for the live workbench
  useEffect(() => {
    if (!workbenchSession) return;
    const sessionId = workbenchSession.id;

    const applyUpdate = (latest: LiveServerSessionSummary) => {
      setWorkbenchSession((prev) => {
        if (
          prev &&
          prev.status !== 'PENDING_VERIFICATION' &&
          latest.status === 'PENDING_VERIFICATION'
        ) {
          pushEvent(
            'info',
            `Buyer submitted UTR ${latest.submittedUtr} — awaiting automatic bank credit match or approval.`
          );
          onServerSessionsChanged?.();
        } else if (prev && prev.status !== 'CONFIRMED' && latest.status === 'CONFIRMED') {
          pushEvent(
            'success',
            `Real-time SSE confirmed ${latest.orderId} via ${formatVerificationBadge(latest.verifiedBy)} (UTR: ${latest.submittedUtr || 'verified'}).`
          );
          onServerSessionsChanged?.();
        }
        return latest;
      });
    };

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

    let eventSource: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      try {
        eventSource = new EventSource(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/events`
        );
        eventSource.addEventListener('session', (evt) => {
          try {
            const parsed = JSON.parse((evt as MessageEvent<string>).data) as LiveServerSessionSummary;
            if (parsed && parsed.id === sessionId) {
              applyUpdate(parsed);
            }
          } catch {
            // Ignore malformed SSE payload
          }
        });
      } catch {
        eventSource = null;
      }
    }

    const pollId = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`);
        if (!res.ok) return;
        const latest = (await res.json()) as LiveServerSessionSummary;
        applyUpdate(latest);
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);

    return () => {
      window.removeEventListener('message', handleMessage);
      if (eventSource) eventSource.close();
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

  const cartItemPrimary = Math.max(1, Math.round(numericAmount * 0.7));
  const cartItemSecondary = Math.max(1, numericAmount - cartItemPrimary);

  const snippets: Record<IntegrationTab, string> = {
    shop: `<!-- Shopping Cart / E-Commerce Checkout (Shopify, WooCommerce, Custom Storefronts) -->
<!-- ZERO API keys or secrets required in your storefront code -->
<script src="${liveOrigin}/sdk/aegispay.js"></script>
<script>
  async function checkoutShoppingCart(cartItems, orderId) {
    // cartItems example: [{ name: '${escapeJs(safeDesc)}', price: ${cartItemPrimary}, quantity: 1 }, { name: 'Express Delivery', price: ${cartItemSecondary}, quantity: 1 }]
    await window.AegisPay.pay({
      items: cartItems,
      currency: '${currency}',
      orderId: orderId, // e.g. 'ORD_' + Date.now()${
        includeExplicitUpi
          ? `\n      upiId: '${escapeJs(activeVpa)}',\n      merchantName: '${escapeJs(safeBrand)}',`
          : ''
      }${safeReturn ? `\n      returnUrl: '${escapeJs(safeReturn)}',` : ''}
      autoClose: true,
      autoCloseDelayMs: 2200,
      onSuccess: async (receipt) => {
        // Fires strictly once in real time via SSE/postMessage when confirmed
        // Optional zero-key gateway confirmation proof check before fulfilling the order:
        const proof = await window.AegisPay.verifyReceipt(receipt.sessionId, receipt.confirmationProof);
        if (proof.valid) {
          console.log('Gateway confirmed!', receipt.receiptId, receipt.confirmationId, receipt.utr);
        }
      },
      onRejected: (receipt) => {
        console.warn('Payment rejected for order:', receipt.orderId);
      }
    });
  }
</script>`,

    html: `<!-- Works in Plain HTML, WordPress, Webflow, Wix, Squarespace, Shopify — ZERO API keys & ZERO JS -->
<script src="${liveOrigin}/sdk/aegispay.js"></script>

<button
  type="button"
  data-aegispay-amount="${numericAmount}"
  data-aegispay-currency="${currency}"
  data-aegispay-description="${escapeAttr(safeDesc)}"
  data-aegispay-auto-close="true"${
    includeExplicitUpi
      ? `\n  data-aegispay-upi="${escapeAttr(activeVpa)}"\n  data-aegispay-merchant="${escapeAttr(safeBrand)}"`
      : ''
  }${safeReturn ? `\n  data-aegispay-return-url="${escapeAttr(safeReturn)}"` : ''}
>
  ${escapeAttr(safeLabel)}
</button>`,

    js: `// React / Next.js / Vue / Svelte — ZERO API keys in client bundle
// Load <script src="${liveOrigin}/sdk/aegispay.js" async></script> in index.html or layout.tsx

export function PayNowButton({ orderId, amount = ${numericAmount} }) {
  async function handlePay() {
    const res = await window.AegisPay.pay({
      amount,
      currency: '${currency}',
      orderId,
      description: '${escapeJs(safeDesc)}',${
        includeExplicitUpi
          ? `\n      upiId: '${escapeJs(activeVpa)}',\n      merchantName: '${escapeJs(safeBrand)}',`
          : ''
      }${safeReturn ? `\n      returnUrl: '${escapeJs(safeReturn)}',` : ''}
      autoClose: true,
      onSuccess: (receipt) => {
        // Auto-completed in real time via SSE bank match or merchant confirmation
        console.log('Verified receipt:', receipt.orderId, receipt.utr);
      },
    });

    // Optional: subscribe to live session events even if modal is dismissed
    if (res?.session?.id) {
      const stop = window.AegisPay.watchSession(res.session.id, {
        onSuccess: (s) => console.log('Confirmed:', s.orderId, s.submittedUtr),
      });
      return stop;
    }
  }

  return <button type="button" onClick={handlePay}>${escapeAttr(safeLabel)}</button>;
}`,

    mobile: `// Flutter, React Native, Android (Chrome Custom Tabs) & iOS (SFSafariViewController)
// ZERO API keys or secrets embedded inside your mobile binary!

// 1. Create a server-locked payment session directly from the mobile app:
const res = await fetch('${liveOrigin}/api/v1/public/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    amount: ${numericAmount},
    currency: '${currency}',
    orderId: 'APP_' + Date.now(),
    description: '${escapeJs(safeDesc)}'${
      includeExplicitUpi ? `,\n    upiId: '${escapeJs(activeVpa)}'` : ''
    }
  }),
});
const session = await res.json();

// 2. Launch UPI app directly (Android/iOS deep link) OR open hosted checkout:
//    UPI Deep-Link: session.upiUri
//    WebView / Custom Tab: session.checkoutUrl

// 3. Auto-complete in real time via SSE stream (or poll GET /api/v1/sessions/:id on app resume):
//    SSE Stream: ${liveOrigin}/api/v1/sessions/{session.id}/events
const statusRes = await fetch('${liveOrigin}/api/v1/sessions/' + encodeURIComponent(session.id));
const latest = await statusRes.json(); // status: 'OPEN' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'REJECTED'`,

    backend: `// Server-to-Server Order Creation & Receipt Verification (Node.js / Express / Next.js / Python)
// ZERO API keys, ZERO webhook secrets, and ZERO third-party SDK credentials required!

// 1. Create a tamper-proof server checkout session for your customer order:
export async function createCheckoutSession(orderId, amount) {
  const res = await fetch('${liveOrigin}/api/v1/public/checkout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orderId,
      amount,
      currency: '${currency}',
      description: '${escapeJs(safeDesc)}',${
        includeExplicitUpi ? `\n      upiId: '${escapeJs(activeVpa)}',` : ''
      }
    }),
  });
  return res.json(); // Returns { id, checkoutUrl, upiUri, upiQrDataUrl }
}

// 2. Verify gateway payment confirmation directly before fulfilling the order (zero secrets needed):
export async function verifyOrderPayment(sessionId, confirmationProof) {
  const res = await fetch('${liveOrigin}/api/v1/receipts/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId, confirmationProof }),
  });
  const result = await res.json();
  // result.valid === true && result.gatewayConfirmed === true confirms authentic payment!
  return result;
}`,

    link: `# Option A — Instant Payment Link (WhatsApp, Email, Instagram Bio, Telegram, SMS)
# ZERO API keys · Opens live auto-verifying checkout:
${directCheckoutUrl}

# Option B — Inline Iframe Embed (drop inside any checkout page):
<iframe
  src="${escapeAttr(iframeCheckoutUrl)}"
  title="AegisPay Verified Checkout"
  style="width: 100%; max-width: 520px; height: 680px; border: 1px solid #e2e8f0; border-radius: 12px;"
  allow="clipboard-write"
></iframe>`,

    bank: `# Automatic Real-Time Payment Completion — Zero Secret Headers or Env Keys Needed!
# IMPORTANT: Keep Android Accessibility Service OFF (UPI apps block payments if Accessibility is enabled).
# Use Gmail Apps Script (bank email alerts, 0 phone permissions) OR Notification Access ONLY:
#
# Matching order (automatic & cross-session safe):
#   1) Exact 12-digit UTR + exact amount
#   2) Unique active Order ID (e.g. ORD_...) + exact amount (auto-completes with zero UTR typing!)
#   3) Single unambiguous open checkout matching exact amount + currency + merchant UPI
#
# Paste your personal forwarder URL (can be enabled, disabled, or rotated anytime in Receive Money):
curl -X POST ${personalHookUrl || `${liveOrigin}/api/v1/bank-alerts/hook/<your-personal-hook>`} \\
  -H "Content-Type: application/json" \\
  -d '{
    "rawText": "Rs. ${numericAmount}.00 credited to a/c XX2041 via UPI Ref No 434298765432 for ORD_1042"
  }'`,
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
          message: `Zero-key session ${session.id} (${session.orderId}) created. SSE auto-detection active.`,
        },
      ]);
      onServerSessionsChanged?.();
    } catch {
      setLiveStatus('Network error while starting live test workbench.');
    } finally {
      setWorkbenchLoading(false);
    }
  }

  async function handleWorkbenchBankSms(mode: 'order-auto' | 'utr-match') {
    if (!workbenchSession) return;
    setWorkbenchBusy(true);
    try {
      const targetUtr =
        mode === 'order-auto'
          ? generateSampleUtr()
          : workbenchSession.submittedUtr || workbenchSampleUtr;
      const prefix =
        workbenchSession.currency === 'USD'
          ? 'USD '
          : workbenchSession.currency === 'EUR'
            ? 'EUR '
            : 'Rs. ';
      const sms =
        mode === 'order-auto'
          ? `${prefix}${workbenchSession.amount.toFixed(2)} credited to a/c XX2041 via UPI Ref No ${targetUtr} for ${workbenchSession.orderId}`
          : `${prefix}${workbenchSession.amount.toFixed(2)} credited to a/c XX2041 via UPI Ref No ${targetUtr}`;
      const res = await merchantApiFetch('/api/v1/bank-alerts/ingest', {
        method: 'POST',
        body: JSON.stringify({
          rawText: sms,
          orderId: mode === 'order-auto' ? workbenchSession.orderId : undefined,
        }),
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
          `Bank SMS matched (${prefix}${workbenchSession.amount.toFixed(2)} · UTR ${targetUtr}) -> Auto-completed via ${formatVerificationBadge(data.confirmedSession.verifiedBy)}!`
        );
      } else {
        pushEvent(
          'info',
          `Bank SMS pre-logged for UTR ${targetUtr}. Submit ${targetUtr} in the buyer checkout on the left to watch instant matching.`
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
        autoClose: true,
        onSessionCreated: (created) => {
          onServerSessionsChanged?.();
          setLiveStatus(
            `Zero-key modal opened for ${created.orderId} (${created.id}). Use "Test End-to-End Payment" to watch real-time auto-verification side-by-side.`
          );
        },
        onSuccess: (receipt) => {
          setLiveStatus(
            `Zero-key checkout auto-confirmed! Order ${receipt.orderId || 'verified'} · Bank UTR: ${receipt.utr || 'confirmed'}.`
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

  const activeGuidance = TAB_GUIDANCE[activeTab];

  return (
    <section
      aria-label="Universal zero-key website, shopping, and app integration builder"
      className="bg-white border border-slate-200 rounded-xl overflow-hidden"
    >
      {/* Header */}
      <div className="px-6 py-5 border-b border-slate-200 flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 className="text-lg font-semibold text-slate-900">
            Universal Payment Integration — Shopping, Websites &amp; Mobile Apps
          </h2>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">
            Integrate into shopping carts, Shopify, WordPress, plain HTML, React/Next.js, Flutter/React Native, or backend servers without exposing API keys or secrets. Payments settle directly to{' '}
            <code className="font-mono text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">
              {activeVpa}
            </code>{' '}
            and auto-complete in real time via SSE.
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
            <ShoppingBag className="w-3.5 h-3.5" aria-hidden="true" />
            Live Shopping Demo
            <ExternalLink className="w-3 h-3 text-slate-400" aria-hidden="true" />
          </a>
        </div>
      </div>

      {/* Interactive Side-by-Side End-to-End Verification Workbench */}
      {workbenchSession && (
        <div className="p-6 bg-slate-50 border-b border-slate-200 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Interactive Auto-Verification Tester ({workbenchSession.orderId})
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Click &ldquo;Auto-Verify via Bank SMS (No UTR Needed)&rdquo; on the right to watch the buyer checkout on the left auto-complete in real time via SSE, or test UTR submission.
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
                      {workbenchSession.submittedUtr || 'Optional (Auto-detect active)'}
                    </dd>
                  </div>
                  {workbenchSession.status === 'CONFIRMED' && (
                    <>
                      <div className="py-1.5 flex justify-between gap-3">
                        <dt className="text-slate-500">Receipt Number</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {workbenchSession.receiptId || 'Issued'}
                        </dd>
                      </div>
                      <div className="py-1.5 flex justify-between gap-3">
                        <dt className="text-slate-500">Gateway Confirmation</dt>
                        <dd className="font-mono font-semibold text-emerald-700">
                          {workbenchSession.confirmationId || 'Confirmed'}
                        </dd>
                      </div>
                      <div className="py-1.5 flex justify-between gap-3">
                        <dt className="text-slate-500">Verification Source</dt>
                        <dd className="font-medium text-emerald-700">
                          {formatVerificationBadge(workbenchSession.verifiedBy)}
                        </dd>
                      </div>
                    </>
                  )}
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
                        onClick={() => void handleWorkbenchBankSms('order-auto')}
                        className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50"
                      >
                        <Zap className="w-3.5 h-3.5" aria-hidden="true" />
                        {workbenchBusy
                          ? 'Auto-Confirming...'
                          : 'Auto-Verify via Bank SMS (No UTR Needed)'}
                      </button>

                      <button
                        type="button"
                        disabled={workbenchBusy}
                        onClick={() => void handleWorkbenchBankSms('utr-match')}
                        className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50"
                      >
                        <Smartphone className="w-3.5 h-3.5" aria-hidden="true" />
                        {workbenchSession.submittedUtr
                          ? `Match Buyer UTR SMS (${workbenchSession.submittedUtr})`
                          : `Pre-Log UTR SMS (${workbenchSampleUtr})`}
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
            Include explicit UPI ID (<span className="font-mono text-slate-800">{activeVpa}</span>) inside the snippet (useful when powering multiple stores from one gateway)
          </span>
        </label>
      </div>

      {/* Platform Tabs + Copy Button */}
      <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Integration platform snippets"
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg"
        >
          {PLATFORM_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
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

      {/* Active Platform Context Banner */}
      <div className="px-6 py-3 bg-white border-b border-slate-100 flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <p className="text-xs font-semibold text-slate-900">{activeGuidance.title}</p>
          <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">{activeGuidance.summary}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono font-medium text-emerald-700 shrink-0">
          <Lock className="w-3.5 h-3.5" aria-hidden="true" />
          {activeGuidance.keyRequirement}
        </span>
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

      {/* Step-by-Step Setup & Zero-Leak Security Guide */}
      <div className="px-6 py-5 bg-slate-50 border-t border-slate-200 space-y-4">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-slate-900">
            Step-by-Step Setup &amp; Zero-Leak Security Guide
          </h3>
        </div>

        <ol className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs text-slate-600">
          <li className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <p className="font-semibold text-slate-900">1. Save Your Payout Account</p>
            <p className="leading-relaxed">
              Open <strong className="text-slate-800">Receive Money</strong> and save your real UPI ID or bank account. Keep <strong className="text-slate-800">Bank SMS / Manual</strong> verification enabled for live production orders.
            </p>
          </li>

          <li className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <p className="font-semibold text-slate-900">2. Paste Zero-Key Checkout Code</p>
            <p className="leading-relaxed">
              Copy the snippet for your store, website, or mobile app above. Frontend buttons, cart modals, and mobile links use public session endpoints with zero embedded API keys.
            </p>
          </li>

          <li className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <p className="font-semibold text-slate-900">3. Connect Zero-Key Bank Auto-Verify</p>
            <p className="leading-relaxed">
              Copy your personal Bank Alert Forwarder URL from <strong className="text-slate-800">Receive Money</strong> (or the <strong className="text-slate-800">Auto-Verify SMS</strong> tab above). Matching UTR, Order ID, or exact amount auto-completes buyer checkouts instantly via SSE and triggers{' '}
              <code className="font-mono text-slate-900">onSuccess</code> /{' '}
              <code className="font-mono text-slate-900">returnUrl</code>.
            </p>
          </li>

          <li className="bg-white border border-slate-200 rounded-lg p-4 space-y-1.5">
            <p className="font-semibold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
              4. Zero External Keys Required
            </p>
            <p className="leading-relaxed">
              No Firebase, Stripe, Razorpay, or custom API keys are needed. AegisPay persists state on your server, auto-manages signing keys internally, and lets any storefront verify receipts via{' '}
              <code className="font-mono text-slate-900">/api/v1/receipts/verify</code> without leaking secrets.
            </p>
          </li>
        </ol>
      </div>
    </section>
  );
}
