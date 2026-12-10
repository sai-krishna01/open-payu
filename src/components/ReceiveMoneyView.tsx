import { useEffect, useMemo, useState } from 'react';
import {
  Building2,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Landmark,
  Link2,
  MessageSquare,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  XCircle,
} from 'lucide-react';
import {
  getPersonalBankHook,
  merchantApiFetch,
  rotatePersonalBankHook,
  togglePersonalBankHook,
  type BankHookInfo,
  type LiveBankAlertSummary,
  type LiveServerSessionSummary,
} from '../lib/consoleApi';
import {
  buildPaymentLinkUrl,
  formatCurrency,
  generateOrderId,
  type PaymentLinkPayload,
} from '../lib/paymentEngine';
import type {
  Currency,
  MerchantConfig,
  UpiVerificationMode,
} from '../types/gateway';

interface ReceiveMoneyViewProps {
  config: MerchantConfig;
  pendingBankReviewCount: number;
  onSaveConfig: (next: MerchantConfig) => Promise<void>;
  onOpenCustomerCheckout: (payload: PaymentLinkPayload) => void;
  onOpenLiveSession: (sessionId: string) => void;
  onGoToPendingLedger: () => void;
  onServerSessionsChanged?: () => void;
}

export function ReceiveMoneyView({
  config,
  pendingBankReviewCount,
  onSaveConfig,
  onOpenCustomerCheckout,
  onOpenLiveSession,
  onGoToPendingLedger,
  onServerSessionsChanged,
}: ReceiveMoneyViewProps) {
  // Receiving account settings state
  const [upiVpa, setUpiVpa] = useState(config.upiVpa);
  const [upiVerificationMode, setUpiVerificationMode] = useState<UpiVerificationMode>(
    config.upiVerificationMode
  );
  const [payoutAccountName, setPayoutAccountName] = useState(config.payoutAccountName);
  const [payoutBankName, setPayoutBankName] = useState(config.payoutBankName);
  const [payoutAccountNumber, setPayoutAccountNumber] = useState(config.payoutAccountNumber);
  const [payoutIfscOrSwift, setPayoutIfscOrSwift] = useState(config.payoutIfscOrSwift);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [saveError, setSaveError] = useState('');

  // Live ₹1 test UPI QR preview state
  const [testQrDataUrl, setTestQrDataUrl] = useState('');
  const [testQrLoading, setTestQrLoading] = useState(false);
  const [qrNonce, setQrNonce] = useState(0);

  // Shareable Customer Payment Link Builder state
  const [linkOrderId, setLinkOrderId] = useState(() => generateOrderId('INV'));
  const [linkAmount, setLinkAmount] = useState(1499);
  const [linkCurrency, setLinkCurrency] = useState<Currency>(config.currency);
  const [linkDesc, setLinkDesc] = useState('Invoice Payment');
  const [linkCustomerName, setLinkCustomerName] = useState('');
  const [linkCustomerEmail, setLinkCustomerEmail] = useState('');
  const [creatingSession, setCreatingSession] = useState(false);
  const [createdServerSession, setCreatedServerSession] = useState<LiveServerSessionSummary | null>(
    null
  );
  const [linkError, setLinkError] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedWhatsapp, setCopiedWhatsapp] = useState(false);
  const [copiedBridge, setCopiedBridge] = useState(false);

  // Real-time Server Sessions & Zero-Key Personal Bank Credit Alert Bridge state
  const [liveSessions, setLiveSessions] = useState<LiveServerSessionSummary[]>([]);
  const [bankAlerts, setBankAlerts] = useState<LiveBankAlertSummary[]>([]);
  const [bankHook, setBankHook] = useState<BankHookInfo | null>(null);
  const [rotatingHook, setRotatingHook] = useState(false);
  const [togglingHook, setTogglingHook] = useState(false);
  const [smsRawText, setSmsRawText] = useState(
    'Rs. 1,499.00 credited to a/c XX2041 via UPI Ref No 434298765432'
  );
  const [ingestingAlert, setIngestingAlert] = useState(false);
  const [ingestFeedback, setIngestFeedback] = useState('');
  const [ingestError, setIngestError] = useState('');
  const [sessionActionId, setSessionActionId] = useState('');

  // Sync local form when persisted server state hydrates
  useEffect(() => {
    setUpiVpa(config.upiVpa);
    setUpiVerificationMode(config.upiVerificationMode);
    setPayoutAccountName(config.payoutAccountName);
    setPayoutBankName(config.payoutBankName);
    setPayoutAccountNumber(config.payoutAccountNumber);
    setPayoutIfscOrSwift(config.payoutIfscOrSwift);
    setLinkCurrency(config.currency);
  }, [config]);

  async function refreshLiveSessions() {
    try {
      const res = await merchantApiFetch('/api/v1/sessions');
      if (!res.ok) return;
      const data = (await res.json()) as {
        sessions: LiveServerSessionSummary[];
        bankAlerts: LiveBankAlertSummary[];
      };
      setLiveSessions(data.sessions || []);
      setBankAlerts(data.bankAlerts || []);
    } catch {
      // Ignore transient refresh errors
    }
  }

  useEffect(() => {
    void refreshLiveSessions();
    void getPersonalBankHook().then((info) => {
      if (info) setBankHook(info);
    });

    let source: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        source = new window.EventSource('/api/v1/merchant/events');
        source.addEventListener('merchant_update', (event) => {
          try {
            const payload = JSON.parse((event as MessageEvent).data) as {
              sessions?: LiveServerSessionSummary[];
              bankAlerts?: LiveBankAlertSummary[];
            };
            if (Array.isArray(payload.sessions)) setLiveSessions(payload.sessions);
            if (Array.isArray(payload.bankAlerts)) setBankAlerts(payload.bankAlerts);
          } catch {
            // Ignore malformed SSE frame
          }
        });
      } catch {
        source = null;
      }
    }

    const id = window.setInterval(() => {
      void refreshLiveSessions();
    }, 5000);
    return () => {
      source?.close();
      window.clearInterval(id);
    };
  }, []);

  // Fetch genuine scannable ₹1 UPI test QR for the currently entered VPA
  useEffect(() => {
    const cleanVpa = upiVpa.trim();
    if (!cleanVpa || !cleanVpa.includes('@')) {
      setTestQrDataUrl('');
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setTestQrLoading(true);
      try {
        const res = await fetch('/api/gateway/upi-qr', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            vpa: cleanVpa,
            merchantName: config.brandName,
            amount: 1,
            orderId: `VERIFY_${qrNonce || 1}`,
            currency: 'INR',
          }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as { qrDataUrl: string };
        if (!cancelled) {
          setTestQrDataUrl(data.qrDataUrl);
        }
      } catch {
        // Ignore transient network errors
      } finally {
        if (!cancelled) setTestQrLoading(false);
      }
    }, 220);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [upiVpa, config.brandName, qrNonce]);

  const origin =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'https://your-gateway-host';

  const paymentLinkPayload: PaymentLinkPayload = useMemo(
    () => ({
      orderId: linkOrderId.trim() || generateOrderId('INV'),
      amount: Math.max(1, Number(linkAmount) || 1),
      currency: linkCurrency,
      description: linkDesc.trim() || 'Direct Merchant Payment',
      customerName: linkCustomerName.trim(),
      customerEmail: linkCustomerEmail.trim(),
    }),
    [linkOrderId, linkAmount, linkCurrency, linkDesc, linkCustomerName, linkCustomerEmail]
  );

  const activeShareUrl = useMemo(() => {
    if (createdServerSession?.checkoutUrl) return createdServerSession.checkoutUrl;
    return buildPaymentLinkUrl(origin, paymentLinkPayload);
  }, [createdServerSession, origin, paymentLinkPayload]);

  async function handleSaveReceivingSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaveMessage('');
    setSaveError('');

    const trimmedVpa = upiVpa.trim();
    if (!trimmedVpa.includes('@') || trimmedVpa.length < 4) {
      setSaveError('Enter a valid UPI ID / VPA (for example: yourname@okhdfcbank or business@icici).');
      return;
    }

    setSaving(true);
    try {
      await onSaveConfig({
        ...config,
        upiVpa: trimmedVpa,
        upiVerificationMode,
        payoutAccountName: payoutAccountName.trim(),
        payoutBankName: payoutBankName.trim(),
        payoutAccountNumber: payoutAccountNumber.trim(),
        payoutIfscOrSwift: payoutIfscOrSwift.trim().toUpperCase(),
        cardAcquirer: 'SANDBOX',
        updatedAt: new Date().toISOString(),
      });
      setSaveMessage(
        'Receiving details saved. New payment sessions will use your updated UPI ID and bank account.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateVerifiedServerLink(openImmediately = false) {
    setLinkError('');
    setCreatingSession(true);
    try {
      const res = await merchantApiFetch('/api/v1/sessions', {
        method: 'POST',
        body: JSON.stringify({
          orderId: paymentLinkPayload.orderId,
          amount: paymentLinkPayload.amount,
          currency: paymentLinkPayload.currency,
          description: paymentLinkPayload.description,
          merchantName: config.brandName,
          merchantSupportEmail: config.supportEmail,
          accentColor: config.accentColor,
          merchantVpa: upiVpa.trim() || config.upiVpa,
          payoutAccountName: payoutAccountName.trim(),
          payoutBankName: payoutBankName.trim(),
          payoutAccountNumber: payoutAccountNumber.trim(),
          payoutIfscOrSwift: payoutIfscOrSwift.trim().toUpperCase(),
          customerName: paymentLinkPayload.customerName,
          customerEmail: paymentLinkPayload.customerEmail,
          webhookUrl: config.webhookUrl,
        }),
      });
      const data = (await res.json()) as LiveServerSessionSummary & { error?: string };
      if (!res.ok) {
        setLinkError(data.error || 'Could not create server payment session.');
        return;
      }
      setCreatedServerSession(data);
      void refreshLiveSessions();
      onServerSessionsChanged?.();
      if (openImmediately) {
        onOpenLiveSession(data.id);
      }
    } catch {
      setLinkError('Network error while creating verified session.');
    } finally {
      setCreatingSession(false);
    }
  }

  async function handleIngestBankAlert(e: React.FormEvent) {
    e.preventDefault();
    setIngestFeedback('');
    setIngestError('');
    setIngestingAlert(true);
    try {
      const res = await merchantApiFetch('/api/v1/bank-alerts/ingest', {
        method: 'POST',
        body: JSON.stringify({ rawText: smsRawText }),
      });
      const data = (await res.json()) as {
        error?: string;
        matched?: boolean;
        alert?: LiveBankAlertSummary;
        confirmedSession?: LiveServerSessionSummary | null;
      };
      if (!res.ok || !data.alert) {
        setIngestError(data.error || 'Could not parse credit alert.');
        return;
      }
      if (data.matched && data.confirmedSession) {
        setIngestFeedback(
          `Matched & auto-confirmed order ${data.confirmedSession.orderId} (${formatCurrency(
            data.alert.amount,
            data.alert.currency
          )} · UTR ${data.alert.utr})!`
        );
      } else {
        setIngestFeedback(
          `Bank credit logged (${formatCurrency(data.alert.amount, data.alert.currency)} · UTR ${
            data.alert.utr
          }). Any customer submitting this UTR for this exact amount will be auto-confirmed instantly.`
        );
      }
      void refreshLiveSessions();
      onServerSessionsChanged?.();
    } finally {
      setIngestingAlert(false);
    }
  }

  async function handleManualSessionAction(sessionId: string, action: 'confirm' | 'reject') {
    setSessionActionId(sessionId);
    try {
      await merchantApiFetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      await refreshLiveSessions();
      onServerSessionsChanged?.();
    } finally {
      setSessionActionId('');
    }
  }

  function handleLoadPendingSms(session: LiveServerSessionSummary) {
    const currencyPrefix =
      session.currency === 'USD' ? 'USD ' : session.currency === 'EUR' ? 'EUR ' : 'Rs. ';
    const amountFormatted = session.amount.toFixed(2);
    const ref =
      session.submittedUtr ||
      `4342${Math.floor(10000000 + Math.random() * 89999999)}`;
    const orderSuffix = session.submittedUtr ? '' : ` for ${session.orderId}`;
    setSmsRawText(
      `${currencyPrefix}${amountFormatted} credited to a/c XX2041 via UPI Ref No ${ref}${orderSuffix}`
    );
    setIngestFeedback('');
    setIngestError('');
    const el = document.getElementById('bank-sms-input');
    if (el) {
      el.focus();
    }
  }

  function handleCopyLink() {
    void navigator.clipboard.writeText(activeShareUrl);
    setCopiedLink(true);
    window.setTimeout(() => setCopiedLink(false), 2000);
  }

  function handleCopyWhatsappText() {
    const msg = `Hi${linkCustomerName.trim() ? ` ${linkCustomerName.trim()}` : ''}, please complete your payment of ${formatCurrency(
      paymentLinkPayload.amount,
      paymentLinkPayload.currency
    )} for ${paymentLinkPayload.description} (${paymentLinkPayload.orderId}) to ${config.brandName} using this verified payment link:\n${activeShareUrl}`;
    void navigator.clipboard.writeText(msg);
    setCopiedWhatsapp(true);
    window.setTimeout(() => setCopiedWhatsapp(false), 2000);
  }

  const pendingServerSessions = liveSessions.filter((s) => s.status === 'PENDING_VERIFICATION').length;
  const totalPendingCount = pendingBankReviewCount + pendingServerSessions;

  return (
    <div className="space-y-8">
      {/* Page Heading */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
            Receive Money &amp; Real Verification
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Configure your real UPI ID and bank account, create tamper-proof payment links, and auto-confirm orders from real bank SMS/email credit alerts.
          </p>
        </div>

        {totalPendingCount > 0 && (
          <button
            type="button"
            onClick={onGoToPendingLedger}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-lg hover:bg-amber-100 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
          >
            <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
            {totalPendingCount} {totalPendingCount === 1 ? 'payment' : 'payments'} awaiting confirmation
          </button>
        )}
      </div>

      {/* 3-Rail Settlement Status Strip */}
      <section
        aria-label="How money settles across payment rails"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-200"
      >
        <div className="p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900">
              <QrCode className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              Direct UPI QR
            </span>
            <span className="text-xs font-medium text-emerald-700">Live · 0% Fee</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Funds land instantly in the bank linked to{' '}
            <span className="font-mono text-slate-900">{config.upiVpa}</span> and auto-confirm via the Bank Alert Bridge or 1-click approval.
          </p>
        </div>

        <div className="p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Landmark className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              Direct Bank Transfer
            </span>
            <span className="text-xs font-medium text-emerald-700">Live · 0% Fee</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Buyers transfer via IMPS, NEFT, or Wire directly to{' '}
            <span className="font-medium text-slate-900">{config.payoutBankName || 'your bank'}</span>{' '}
            with anti-replay UTR locking.
          </p>
        </div>

        <div className="p-5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900">
              <CreditCard className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
              Cards, 3-D Secure &amp; Wallets
            </span>
            <span className="text-xs font-medium text-emerald-700">Built-In · Zero Keys</span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Built-in PCI-safe card tokenizer, 3-D Secure 2.0 OTP verification, NetBanking, Wallets, and COD run directly on this server without external gateway keys.
          </p>
        </div>
      </section>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Column: Receiving Account Configuration */}
        <form
          onSubmit={handleSaveReceivingSettings}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-6 flex flex-col justify-between"
        >
          <div className="space-y-6">
            <div className="pb-4 border-b border-slate-100">
              <h2 className="text-base font-semibold text-slate-900">
                1. Your Receiving Accounts
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Replace the defaults below with your own UPI ID and bank account. Changes apply immediately to every new payment session.
              </p>
            </div>

            {saveError && (
              <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs font-medium text-red-700">
                {saveError}
              </div>
            )}

            {saveMessage && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-medium text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{saveMessage}</span>
              </div>
            )}

            {/* Direct UPI Receiving */}
            <div className="space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <QrCode className="w-4 h-4 text-slate-500" aria-hidden="true" />
                Direct UPI Receiving (Instant to Bank)
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="receive-upi-vpa" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Your Real UPI ID / VPA
                  </label>
                  <input
                    id="receive-upi-vpa"
                    type="text"
                    required
                    value={upiVpa}
                    onChange={(e) => setUpiVpa(e.target.value)}
                    placeholder="yourname@okhdfcbank"
                    className="w-full h-10 px-3 text-sm font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Works with Google Pay, PhonePe, Paytm, BHIM, and all UPI apps.
                  </p>
                </div>

                <div>
                  <label htmlFor="receive-verification-mode" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Payment Capture &amp; Confirmation Mode
                  </label>
                  <select
                    id="receive-verification-mode"
                    value={upiVerificationMode}
                    onChange={(e) => setUpiVerificationMode(e.target.value as UpiVerificationMode)}
                    className="w-full h-10 px-3 text-xs font-medium bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="MANUAL_REVIEW">Real Bank / UPI Auto-Match</option>
                    <option value="AUTO_CAPTURE">Auto-Capture Mode (No UTR Required)</option>
                  </select>
                  <p className="mt-1 text-[11px] text-slate-500">
                    {upiVerificationMode === 'MANUAL_REVIEW'
                      ? 'Auto-confirms when a real Bank SMS or GPay/PhonePe notification arrives, or via 1-click Confirm Received (no manual UTR required).'
                      : 'Instantly auto-captures & issues official receipts when the buyer clicks "I\'ve Paid" on any device — zero manual UTR needed.'}
                  </p>
                </div>
              </div>
            </div>

            {/* Direct Bank Transfer Details */}
            <div className="pt-5 border-t border-slate-100 space-y-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <Building2 className="w-4 h-4 text-slate-500" aria-hidden="true" />
                Direct Bank Account (IMPS / NEFT / Wire / IBAN)
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="payout-account-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Account Holder / Business Name
                  </label>
                  <input
                    id="payout-account-name"
                    type="text"
                    maxLength={100}
                    value={payoutAccountName}
                    onChange={(e) => setPayoutAccountName(e.target.value)}
                    placeholder="Your Full Name or Company"
                    className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label htmlFor="payout-bank-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Bank Name
                  </label>
                  <input
                    id="payout-bank-name"
                    type="text"
                    maxLength={100}
                    value={payoutBankName}
                    onChange={(e) => setPayoutBankName(e.target.value)}
                    placeholder="e.g. HDFC Bank / SBI / Chase"
                    className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label htmlFor="payout-account-number" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Account Number / IBAN
                  </label>
                  <input
                    id="payout-account-number"
                    type="text"
                    maxLength={40}
                    value={payoutAccountNumber}
                    onChange={(e) => setPayoutAccountNumber(e.target.value)}
                    placeholder="e.g. 50200084910421"
                    className="w-full h-9 px-3 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <label htmlFor="payout-ifsc-swift" className="block text-xs font-medium text-slate-700 mb-1.5">
                    IFSC / Routing / SWIFT Code
                  </label>
                  <input
                    id="payout-ifsc-swift"
                    type="text"
                    maxLength={32}
                    value={payoutIfscOrSwift}
                    onChange={(e) => setPayoutIfscOrSwift(e.target.value)}
                    placeholder="e.g. HDFC0000240"
                    className="w-full h-9 px-3 text-xs font-mono uppercase border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            </div>

            {/* Self-Hosted Card & 3-D Secure Engine */}
            <div className="pt-5 border-t border-slate-100 space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                <CreditCard className="w-4 h-4 text-slate-500" aria-hidden="true" />
                Built-In Card Vault &amp; 3-D Secure 2.0
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Card tokenization, Luhn &amp; BIN fraud screening, 3-D Secure OTP challenges, NetBanking, Wallets, and Cash on Delivery run natively inside AegisPay with zero third-party keys required. Direct UPI QR and Direct Bank Transfers settle real money straight to your account above with 0% gateway fees.
              </p>
            </div>
          </div>

          <div className="pt-5 border-t border-slate-100 flex items-center justify-between gap-4">
            <span className="text-xs text-slate-500">
              Tamper-proof server sessions lock your amount and UPI ID on the backend.
            </span>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {saving ? 'Saving...' : 'Save Receiving Details'}
            </button>
          </div>
        </form>

        {/* Right Column: Live ₹1 UPI Self-Test + Tamper-Proof Verified Payment Link Builder */}
        <div className="lg:col-span-5 flex flex-col gap-6">
          {/* Live ₹1 Self-Test UPI QR */}
          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Live ₹1 UPI Self-Test
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Scan with your phone to verify your bank receives money
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrNonce((n) => n + 1)}
                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                Refresh
              </button>
            </div>

            <div className="flex items-center gap-4">
              <div className="w-28 h-28 shrink-0 border border-slate-200 rounded-lg bg-white p-1.5 flex items-center justify-center">
                {testQrDataUrl && !testQrLoading ? (
                  <img
                    src={testQrDataUrl}
                    alt={`Live ₹1 test UPI QR for ${upiVpa}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <span className="text-[11px] text-slate-400 text-center px-1">
                    {upiVpa.includes('@') ? 'Loading QR...' : 'Enter UPI ID'}
                  </span>
                )}
              </div>
              <div className="min-w-0 space-y-1.5">
                <p className="text-xs font-medium text-slate-500">Destination VPA</p>
                <p className="text-sm font-mono font-semibold text-slate-900 break-all">
                  {upiVpa || 'Not configured'}
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Test amount: <span className="font-mono font-medium text-slate-900">₹1.00</span>. Your UPI app shows your bank account name before you enter your PIN.
                </p>
              </div>
            </div>
          </section>

          {/* Tamper-Proof Server Payment Link Builder */}
          <section className="flex-1 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  2. Create Verified Payment Link
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Server-locked amount with live auto-confirmation when bank credit arrives
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setLinkOrderId(generateOrderId('INV'));
                  setCreatedServerSession(null);
                }}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
              >
                New Invoice ID
              </button>
            </div>

            {linkError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {linkError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="link-amount" className="block text-xs font-medium text-slate-700 mb-1">
                  Amount
                </label>
                <input
                  id="link-amount"
                  type="number"
                  min="1"
                  max="10000000"
                  value={linkAmount}
                  onChange={(e) => {
                    setLinkAmount(Number(e.target.value));
                    setCreatedServerSession(null);
                  }}
                  className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>

              <div>
                <label htmlFor="link-currency" className="block text-xs font-medium text-slate-700 mb-1">
                  Currency
                </label>
                <select
                  id="link-currency"
                  value={linkCurrency}
                  onChange={(e) => {
                    setLinkCurrency(e.target.value as Currency);
                    setCreatedServerSession(null);
                  }}
                  className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="INR">INR (₹)</option>
                  <option value="USD">USD ($)</option>
                  <option value="EUR">EUR (€)</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="link-desc" className="block text-xs font-medium text-slate-700 mb-1">
                Payment Purpose / Description
              </label>
              <input
                id="link-desc"
                type="text"
                maxLength={120}
                value={linkDesc}
                onChange={(e) => {
                  setLinkDesc(e.target.value);
                  setCreatedServerSession(null);
                }}
                placeholder="Website Design Milestone 1"
                className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="link-customer-name" className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Name (Optional)
                </label>
                <input
                  id="link-customer-name"
                  type="text"
                  maxLength={80}
                  value={linkCustomerName}
                  onChange={(e) => setLinkCustomerName(e.target.value)}
                  placeholder="Rohan Verma"
                  className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label htmlFor="link-customer-email" className="block text-xs font-medium text-slate-700 mb-1">
                  Customer Email (Optional)
                </label>
                <input
                  id="link-customer-email"
                  type="email"
                  maxLength={120}
                  value={linkCustomerEmail}
                  onChange={(e) => setLinkCustomerEmail(e.target.value)}
                  placeholder="rohan@example.com"
                  className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <p className="text-xs font-medium text-slate-700">
                  {createdServerSession
                    ? `Verified Server Link (${createdServerSession.id})`
                    : 'Shareable Customer URL'}
                </p>
                {!createdServerSession && (
                  <button
                    type="button"
                    disabled={creatingSession}
                    onClick={() => void handleCreateVerifiedServerLink(false)}
                    className="text-xs font-medium text-blue-700 hover:underline disabled:opacity-50"
                  >
                    {creatingSession ? 'Locking...' : 'Lock Server Session'}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-[11px] font-mono text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-2 truncate">
                  {activeShareUrl}
                </code>
                <button
                  type="button"
                  onClick={handleCopyLink}
                  aria-label="Copy customer payment link"
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 shrink-0 whitespace-nowrap"
                >
                  {copiedLink ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      Copy
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="pt-1 flex flex-col sm:flex-row gap-2.5">
              <button
                type="button"
                disabled={creatingSession}
                onClick={() => {
                  if (createdServerSession) {
                    onOpenLiveSession(createdServerSession.id);
                  } else {
                    void handleCreateVerifiedServerLink(true);
                  }
                }}
                className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white rounded-lg transition-opacity hover:opacity-95 disabled:opacity-50 whitespace-nowrap"
                style={{ backgroundColor: config.accentColor }}
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {creatingSession ? 'Creating Session...' : 'Open Verified Checkout'}
              </button>
              <button
                type="button"
                onClick={handleCopyWhatsappText}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                {copiedWhatsapp ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                    Copied Message
                  </>
                ) : (
                  <>
                    <MessageSquare className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    WhatsApp Text
                  </>
                )}
              </button>
            </div>
            <div className="text-right">
              <button
                type="button"
                onClick={() => onOpenCustomerCheckout(paymentLinkPayload)}
                className="text-[11px] text-slate-500 hover:text-slate-900 hover:underline"
              >
                Preview Multi-Method Checkout (Cards + UPI + Wallets)
              </button>
            </div>
          </section>
        </div>
      </div>

      {/* Real-Time Bank SMS / Email Alert Auto-Verification Bridge + Live Sessions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Bank SMS / Email Auto-Verify Bridge */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <h2 className="text-base font-semibold text-slate-900">
                Real Bank Alert Auto-Verification
              </h2>
            </div>
            <div className="inline-flex items-center gap-2.5">
              <button
                type="button"
                disabled={rotatingHook}
                onClick={async () => {
                  setRotatingHook(true);
                  try {
                    const rotated = await rotatePersonalBankHook();
                    if (rotated) setBankHook(rotated);
                  } finally {
                    setRotatingHook(false);
                  }
                }}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap disabled:opacity-50"
              >
                {rotatingHook ? 'Rotating...' : 'Rotate URL'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const targetUrl = bankHook?.hookUrl || `${origin}/api/v1/bank-alerts/ingest`;
                  void navigator.clipboard.writeText(targetUrl);
                  setCopiedBridge(true);
                  window.setTimeout(() => setCopiedBridge(false), 1800);
                }}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                {copiedBridge ? 'Forwarder URL Copied' : 'Copy Forwarder URL'}
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            Forward real bank credit SMS, email alerts, or <strong>Google Pay / PhonePe / Paytm / BharatPe</strong> push notifications from your phone directly to your personal forwarder URL below—<strong>zero secret headers or API keys required</strong>. Matches UTR, Order ID, or exact unambiguous amount (even on push notifications without a 12-digit UTR) to auto-confirm buyer checkouts in real time.
          </p>

          {bankHook && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] font-medium text-slate-700">
                  Incoming Forwarder Status:{' '}
                  <span
                    className={
                      bankHook.enabled
                        ? 'font-semibold text-emerald-700'
                        : 'font-semibold text-amber-700'
                    }
                  >
                    {bankHook.enabled ? 'Enabled' : 'Disabled (Paused)'}
                  </span>
                </p>
                <button
                  type="button"
                  role="switch"
                  aria-checked={bankHook.enabled}
                  disabled={togglingHook}
                  onClick={async () => {
                    setTogglingHook(true);
                    try {
                      const updated = await togglePersonalBankHook(!bankHook.enabled);
                      if (updated) setBankHook(updated);
                    } finally {
                      setTogglingHook(false);
                    }
                  }}
                  className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors whitespace-nowrap disabled:opacity-50 ${
                    bankHook.enabled
                      ? 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                      : 'bg-emerald-700 text-white border-emerald-700 hover:bg-emerald-800'
                  }`}
                >
                  {togglingHook
                    ? 'Updating...'
                    : bankHook.enabled
                      ? 'Disable Forwarder'
                      : 'Enable Forwarder'}
                </button>
              </div>
              <p className="text-[11px] font-medium text-slate-500">
                Personal Zero-Key Forwarder Endpoint (accepts JSON, Form <code className="font-mono text-slate-700">msg/text/body</code>, Raw Text, or GET <code className="font-mono text-slate-700">?text=...</code>)
              </p>
              <code className="block text-[11px] font-mono text-slate-800 break-all">
                {bankHook.hookUrl}
              </code>
              <div className="pt-2 border-t border-slate-200/80 flex items-start gap-2 text-[11px] text-amber-900">
                <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                <p className="leading-relaxed">
                  <strong>Keep Android Accessibility Service OFF:</strong> Never grant Accessibility permission to SMS/notification forwarder apps, or Google Pay / PhonePe / Paytm will show an <em>&ldquo;Accessibility permission detected&rdquo;</em> security block. Use <strong>Gmail bank-email forwarding (0 phone permissions)</strong> or <strong>Notification Access only</strong>, or disable forwarding above and confirm manually.
                </p>
              </div>
            </div>
          )}

          <form onSubmit={handleIngestBankAlert} className="space-y-3">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                <label htmlFor="bank-sms-input" className="block text-xs font-medium text-slate-700">
                  Test Bank Credit SMS / UPI Push Parser
                </label>
                <div className="inline-flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSmsRawText(
                        'Rs. 1,499.00 credited to a/c XX2041 via UPI Ref No 434298765432'
                      )
                    }
                    className="text-blue-700 hover:underline font-medium"
                  >
                    Bank SMS
                  </button>
                  <span className="text-slate-300" aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      const active = liveSessions.find(
                        (s) => s.status === 'OPEN' || s.status === 'PENDING_VERIFICATION'
                      );
                      const amt = active ? active.amount : 1499;
                      setSmsRawText(`You received ₹${amt} from Rahul on Google Pay`);
                    }}
                    className="text-blue-700 hover:underline font-medium"
                  >
                    GPay Push (No UTR)
                  </button>
                </div>
              </div>
              <textarea
                id="bank-sms-input"
                rows={3}
                value={smsRawText}
                onChange={(e) => setSmsRawText(e.target.value)}
                placeholder="Paste any real HDFC / SBI / ICICI SMS or Google Pay / PhonePe / Paytm received notification..."
                className="w-full p-2.5 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            {ingestError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {ingestError}
              </p>
            )}
            {ingestFeedback && (
              <p className="text-xs font-medium text-emerald-700">{ingestFeedback}</p>
            )}

            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-slate-500">
                {bankAlerts.length} bank {bankAlerts.length === 1 ? 'alert' : 'alerts'} logged
              </span>
              <button
                type="submit"
                disabled={ingestingAlert || !smsRawText.trim()}
                className="px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                {ingestingAlert ? 'Matching...' : 'Ingest Bank Alert'}
              </button>
            </div>
          </form>
        </section>

        {/* Live Verified Payment Sessions Queue */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
          <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-blue-700" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Live Verified Payment Sessions
                </h2>
                <p className="text-xs text-slate-500">
                  Real server-side sessions created via API, SDK widget, or Payment Link Builder
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void refreshLiveSessions()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              Refresh
            </button>
          </div>

          {liveSessions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 flex-1 flex items-center justify-center">
              No live server sessions yet. Click &ldquo;Open Verified Checkout&rdquo; above or call POST /api/v1/sessions from any website or app.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-500 font-medium">
                    <th className="py-2.5 pl-6 pr-3">Order &amp; Session</th>
                    <th className="py-2.5 px-3">Amount</th>
                    <th className="py-2.5 px-3">UTR</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 pl-3 pr-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {liveSessions.slice(0, 8).map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/80">
                      <td className="py-2.5 pl-6 pr-3 font-mono">
                        <div className="font-medium text-slate-900">{s.orderId}</div>
                        <div className="text-[11px] text-slate-500">{s.id}</div>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                        {formatCurrency(s.amount, s.currency)}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-slate-700">
                        {s.submittedUtr || '—'}
                      </td>
                      <td className="py-2.5 px-3 font-medium">
                        {s.status === 'CONFIRMED' ? (
                          <span className="text-emerald-700">
                            Confirmed (
                            {s.verifiedBy === 'BANK_ALERT_MATCH' ||
                            s.verifiedBy === 'BANK_ALERT_ORDER_MATCH' ||
                            s.verifiedBy === 'BANK_ALERT_AMOUNT_MATCH'
                              ? 'Auto'
                              : s.verifiedBy === 'SANDBOX_AUTO_CAPTURE'
                                ? 'Sandbox'
                                : 'Manual'}
                            )
                          </span>
                        ) : s.status === 'REFUNDED' ? (
                          <span className="text-slate-700">Refunded</span>
                        ) : s.status === 'PENDING_VERIFICATION' ? (
                          <span className="text-amber-700">Awaiting Confirm</span>
                        ) : s.status === 'REJECTED' ? (
                          <span className="text-red-700">Rejected</span>
                        ) : (
                          <span className="text-slate-600">{s.status}</span>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 pr-6 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {(s.status === 'PENDING_VERIFICATION' || s.status === 'OPEN') && (
                            <button
                              type="button"
                              onClick={() => handleLoadPendingSms(s)}
                              className="text-slate-700 hover:text-blue-700 hover:underline font-medium"
                              title="Pre-fill matching bank credit SMS into the parser on the left"
                            >
                              Load SMS
                            </button>
                          )}
                          {(s.status === 'PENDING_VERIFICATION' || s.status === 'OPEN') && (
                            <>
                              <button
                                type="button"
                                disabled={sessionActionId === s.id}
                                onClick={() => void handleManualSessionAction(s.id, 'confirm')}
                                className="inline-flex items-center gap-1 text-emerald-700 hover:underline font-medium disabled:opacity-50"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                Confirm
                              </button>
                              <button
                                type="button"
                                disabled={sessionActionId === s.id}
                                onClick={() => void handleManualSessionAction(s.id, 'reject')}
                                className="inline-flex items-center gap-1 text-red-700 hover:underline font-medium disabled:opacity-50"
                              >
                                <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                Reject
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => onOpenLiveSession(s.id)}
                            className="text-blue-700 hover:underline font-medium"
                          >
                            Open
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

