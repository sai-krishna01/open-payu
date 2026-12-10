import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Lock,
  QrCode,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type { LiveServerSessionSummary } from '../lib/consoleApi';
import { formatCurrency, validateUtr } from '../lib/paymentEngine';

interface LiveSessionCheckoutViewProps {
  sessionId: string;
  embedded?: boolean;
  onExitToConsole?: () => void;
}

function buildReturnUrlWithReceipt(baseUrl: string, session: LiveServerSessionSummary): string {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    parsed.searchParams.set('aegispay_status', 'confirmed');
    parsed.searchParams.set('orderId', session.orderId);
    parsed.searchParams.set('sessionId', session.id);
    if (session.submittedUtr) {
      parsed.searchParams.set('utr', session.submittedUtr);
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function verificationSourceLabel(verifiedBy: LiveServerSessionSummary['verifiedBy']): string {
  switch (verifiedBy) {
    case 'BANK_ALERT_MATCH':
      return 'Automatic Bank Alert Match (UTR + Amount)';
    case 'BANK_ALERT_ORDER_MATCH':
      return 'Automatic Bank Alert Match (Order ID + Amount)';
    case 'BANK_ALERT_AMOUNT_MATCH':
      return 'Automatic Bank Credit Match (Exact Amount)';
    case 'SANDBOX_AUTO_CAPTURE':
      return 'Sandbox Instant Auto-Capture';
    case 'MERCHANT_MANUAL':
      return 'Merchant Bank Confirmation';
    default:
      return 'Verified';
  }
}

export function LiveSessionCheckoutView({
  sessionId,
  embedded = false,
  onExitToConsole,
}: LiveSessionCheckoutViewProps) {
  const [session, setSession] = useState<LiveServerSessionSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [rail, setRail] = useState<'UPI' | 'BANK_TRANSFER'>('UPI');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [payerVpa, setPayerVpa] = useState('');
  const [utrInput, setUtrInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [copiedKey, setCopiedKey] = useState('');
  const [redirectCountdown, setRedirectCountdown] = useState<number | null>(null);
  const [redirectCancelled, setRedirectCancelled] = useState(false);

  const notifiedParentRef = useRef(false);

  async function fetchSession(silent = false) {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
        cache: 'no-store',
      });
      const data = (await res.json()) as LiveServerSessionSummary & { error?: string };
      if (!res.ok) {
        if (!silent) setLoadError(data.error || 'Payment session not found.');
        return;
      }
      setSession(data);
      setLoadError('');
      setCustomerName((prev) => prev || data.customerName || '');
      setCustomerEmail((prev) => prev || data.customerEmail || '');
    } catch {
      if (!silent) setLoadError('Unable to reach payment gateway server.');
    } finally {
      if (!silent) setLoading(false);
    }
  }

  // Reset state and load on sessionId change
  useEffect(() => {
    notifiedParentRef.current = false;
    setRedirectCountdown(null);
    setRedirectCancelled(false);
    void fetchSession(false);
  }, [sessionId]);

  // Real-time Server-Sent Events (SSE) + fallback polling for BOTH OPEN and PENDING_VERIFICATION
  // so payments auto-complete immediately whether or not the buyer typed a UTR
  useEffect(() => {
    if (!session) return;
    if (session.status !== 'OPEN' && session.status !== 'PENDING_VERIFICATION') return;

    let eventSource: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        eventSource = new window.EventSource(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/events`
        );
        eventSource.addEventListener('session', (event) => {
          try {
            const payload = JSON.parse((event as MessageEvent).data) as LiveServerSessionSummary;
            if (payload && payload.id === sessionId) {
              setSession(payload);
            }
          } catch {
            // Ignore malformed SSE frame
          }
        });
      } catch {
        eventSource = null;
      }
    }

    const pollId = window.setInterval(() => {
      void fetchSession(true);
    }, 2000);

    // Immediately re-check when a mobile customer switches back from their UPI app
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void fetchSession(true);
      }
    };
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      eventSource?.close();
      window.clearInterval(pollId);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, [session?.status, sessionId]);

  // Notify host website iframe parent when embedded via /sdk/aegispay.js
  useEffect(() => {
    if (!embedded || !session || notifiedParentRef.current) return;
    if (session.status === 'CONFIRMED' || session.status === 'REJECTED') {
      notifiedParentRef.current = true;
      try {
        window.parent.postMessage(
          {
            type: session.status === 'CONFIRMED' ? 'aegispay:confirmed' : 'aegispay:rejected',
            sessionId: session.id,
            receipt: {
              sessionId: session.id,
              orderId: session.orderId,
              amount: session.amount,
              currency: session.currency,
              status: session.status,
              utr: session.submittedUtr,
              verifiedBy: session.verifiedBy,
              verifiedAt: session.verifiedAt,
            },
          },
          '*'
        );
      } catch {
        // Ignore cross-frame messaging errors
      }
    }
  }, [embedded, session]);

  const safeReturnUrl =
    session?.returnUrl && session.status === 'CONFIRMED'
      ? buildReturnUrlWithReceipt(session.returnUrl, session)
      : session?.returnUrl && /^https?:\/\//i.test(session.returnUrl)
        ? session.returnUrl
        : '';

  // Auto-redirect back to merchant's shopping store thank-you page after confirmation (non-embedded)
  useEffect(() => {
    if (embedded || !session || session.status !== 'CONFIRMED' || !safeReturnUrl || redirectCancelled) {
      return;
    }
    setRedirectCountdown(3);
    const interval = window.setInterval(() => {
      setRedirectCountdown((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          window.clearInterval(interval);
          window.location.assign(safeReturnUrl);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [embedded, session?.status, safeReturnUrl, redirectCancelled]);

  function copyWithFeedback(key: string, value: string) {
    if (!value) return;
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
  }

  async function handleSubmitUtr(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError('');

    if (!validateUtr(utrInput)) {
      setSubmitError('Enter a valid 12 to 22 character Bank UTR / RRN reference.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}/submit-utr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          utr: utrInput.trim().toUpperCase(),
          rail,
          payerVpa: payerVpa.trim(),
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
        }),
      });
      const data = (await res.json()) as LiveServerSessionSummary & { error?: string };
      if (!res.ok) {
        setSubmitError(data.error || 'Could not submit payment reference.');
        return;
      }
      setSession(data);
    } catch {
      setSubmitError('Network error while verifying payment reference.');
    } finally {
      setSubmitting(false);
    }
  }

  const hasBankTransfer = Boolean(session?.payoutAccountNumber && session?.payoutBankName);
  const isAutoVerified =
    session?.verifiedBy === 'BANK_ALERT_MATCH' ||
    session?.verifiedBy === 'BANK_ALERT_ORDER_MATCH' ||
    session?.verifiedBy === 'BANK_ALERT_AMOUNT_MATCH';

  return (
    <div
      className={`min-h-screen text-slate-900 ${
        embedded ? 'bg-white p-0' : 'bg-slate-50 py-8 sm:py-12 px-4'
      } flex flex-col justify-between`}
    >
      <div className={`w-full ${embedded ? '' : 'max-w-xl mx-auto space-y-5'}`}>
        {!embedded && (
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>Verified Payment Session · {session?.merchantName || 'AegisPay'}</span>
            </div>
            {onExitToConsole && (
              <button
                type="button"
                onClick={onExitToConsole}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Merchant Console
              </button>
            )}
          </div>
        )}

        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            Loading verified payment session...
          </div>
        ) : loadError || !session ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
            <XCircle className="w-8 h-8 text-red-600 mx-auto" aria-hidden="true" />
            <h1 className="text-base font-semibold text-slate-900">Payment Session Unavailable</h1>
            <p className="text-xs text-slate-600">{loadError || 'This link may have expired.'}</p>
          </div>
        ) : (
          <section
            aria-label="Verified payment checkout"
            className={`bg-white overflow-hidden ${
              embedded ? '' : 'border border-slate-200 rounded-xl'
            }`}
          >
            {/* Authoritative Server-Locked Merchant Header */}
            <div
              className="px-6 py-5 text-white flex flex-wrap items-center justify-between gap-4"
              style={{ backgroundColor: session.accentColor || '#1D4ED8' }}
            >
              <div>
                <p className="text-xs text-white/80 font-medium">{session.merchantName}</p>
                <p className="text-2xl font-semibold font-mono tabular-nums mt-0.5">
                  {formatCurrency(session.amount, session.currency)}
                </p>
                <p className="text-xs text-white/80 mt-0.5">{session.description}</p>
              </div>
              <div className="text-right">
                <p className="text-xs font-mono text-white/95">{session.orderId}</p>
                <p className="text-[11px] font-mono text-white/75 mt-1">
                  Server-Verified Amount
                </p>
              </div>
            </div>

            <div className="p-6">
              {/* STATE 1: CONFIRMED */}
              {session.status === 'CONFIRMED' ? (
                <div className="space-y-6 py-2">
                  <div className="flex items-start gap-3">
                    <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h1 className="text-lg font-semibold text-slate-900">
                        Payment Confirmed &amp; Verified
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        {isAutoVerified
                          ? `Your transfer of ${formatCurrency(session.amount, session.currency)} was automatically verified against the merchant's incoming bank credit alert.`
                          : session.verifiedBy === 'SANDBOX_AUTO_CAPTURE'
                            ? `Your sandbox test payment of ${formatCurrency(session.amount, session.currency)} was auto-captured.`
                            : `Your transfer of ${formatCurrency(session.amount, session.currency)} has been verified and confirmed by ${session.merchantName}.`}
                      </p>
                    </div>
                  </div>

                  <dl className="divide-y divide-slate-100 border-y border-slate-200 text-sm">
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Order Reference</dt>
                      <dd className="font-mono text-xs text-slate-900">{session.orderId}</dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Bank UTR Reference</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900">
                        {session.submittedUtr || 'Confirmed'}
                      </dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Verification Source</dt>
                      <dd className="font-mono text-xs text-emerald-700 font-medium">
                        {verificationSourceLabel(session.verifiedBy)}
                      </dd>
                    </div>
                  </dl>

                  {!embedded && safeReturnUrl && redirectCountdown !== null && !redirectCancelled && (
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between gap-3 text-xs text-emerald-800">
                      <span>
                        Returning to {session.merchantName} in{' '}
                        <strong className="font-mono">{redirectCountdown}s</strong>...
                      </span>
                      <button
                        type="button"
                        onClick={() => setRedirectCancelled(true)}
                        className="font-medium underline hover:text-emerald-950"
                      >
                        Stay on receipt
                      </button>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-3">
                    {safeReturnUrl && (
                      <a
                        href={safeReturnUrl}
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white rounded-lg"
                        style={{ backgroundColor: session.accentColor || '#1D4ED8' }}
                      >
                        Return to {session.merchantName}
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    )}
                    {embedded && (
                      <button
                        type="button"
                        onClick={() =>
                          window.parent.postMessage(
                            { type: 'aegispay:closed', sessionId: session.id },
                            '*'
                          )
                        }
                        className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                      >
                        Done
                      </button>
                    )}
                  </div>
                </div>
              ) : session.status === 'REJECTED' || session.status === 'EXPIRED' ? (
                /* STATE 2: REJECTED OR EXPIRED */
                <div className="space-y-4 py-2">
                  <div className="flex items-start gap-3">
                    <XCircle className="w-6 h-6 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h1 className="text-lg font-semibold text-slate-900">
                        {session.status === 'EXPIRED'
                          ? 'Payment Session Expired'
                          : 'Payment Reference Not Confirmed'}
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        {session.status === 'EXPIRED'
                          ? 'This checkout link has expired. Request a new link from the merchant.'
                          : `The submitted reference (${session.submittedUtr}) could not be matched to a bank credit. Contact ${session.merchantSupportEmail || session.merchantName} if funds were debited.`}
                      </p>
                    </div>
                  </div>
                </div>
              ) : session.status === 'PENDING_VERIFICATION' ? (
                /* STATE 3: LIVE AUTO-VERIFICATION STREAM */
                <div className="space-y-6 py-2">
                  <div className="flex items-start gap-3">
                    <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h1 className="text-lg font-semibold text-slate-900">
                        Waiting for Automatic Bank Confirmation
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        UTR <span className="font-mono font-semibold text-slate-900">{session.submittedUtr}</span>{' '}
                        has been received. This screen updates automatically the instant the merchant&apos;s bank credit alert matches or the payment is approved.
                      </p>
                    </div>
                  </div>

                  <dl className="divide-y divide-slate-100 border-y border-slate-200 text-sm">
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Order Reference</dt>
                      <dd className="font-mono text-xs text-slate-900">{session.orderId}</dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Submitted UTR</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900">
                        {session.submittedUtr}
                      </dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Verification Status</dt>
                      <dd className="font-mono text-xs text-amber-700 font-medium">
                        Auto-checking bank credit...
                      </dd>
                    </div>
                  </dl>

                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => void fetchSession(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Check Status Now
                    </button>
                    {!embedded && onExitToConsole && (
                      <button
                        type="button"
                        onClick={onExitToConsole}
                        className="text-xs font-medium text-blue-700 hover:underline"
                      >
                        Open Console to Verify
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                /* STATE 4: OPEN CHECKOUT FORM (with live SSE auto-complete listener active) */
                <form onSubmit={handleSubmitUtr} className="space-y-5">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-slate-100">
                    <div>
                      <label htmlFor="live-cust-name" className="block text-xs font-medium text-slate-700 mb-1">
                        Your Name
                      </label>
                      <input
                        id="live-cust-name"
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Full name"
                        className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                    <div>
                      <label htmlFor="live-cust-email" className="block text-xs font-medium text-slate-700 mb-1">
                        Email for Receipt
                      </label>
                      <input
                        id="live-cust-email"
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>

                  {/* Payment Rail Tabs */}
                  <div role="tablist" aria-label="Payment method" className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rail === 'UPI'}
                      onClick={() => setRail('UPI')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                        rail === 'UPI' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                      Direct UPI QR
                    </button>
                    {hasBankTransfer && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rail === 'BANK_TRANSFER'}
                        onClick={() => setRail('BANK_TRANSFER')}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                          rail === 'BANK_TRANSFER'
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        <Building2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Direct Bank Transfer
                      </button>
                    )}
                  </div>

                  {submitError && (
                    <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs font-medium text-red-700">
                      {submitError}
                    </div>
                  )}

                  {rail === 'UPI' ? (
                    <div className="flex flex-col sm:flex-row gap-5 items-start">
                      <div className="w-44 h-44 shrink-0 border border-slate-200 rounded-xl bg-white p-2 flex items-center justify-center">
                        {session.upiQrDataUrl ? (
                          <img
                            src={session.upiQrDataUrl}
                            alt={`Scannable UPI QR Code for ${session.orderId}`}
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-contain"
                          />
                        ) : (
                          <span className="text-xs text-slate-400">QR unavailable</span>
                        )}
                      </div>
                      <div className="flex-1 min-w-0 space-y-3">
                        <div>
                          <p className="text-xs font-medium text-slate-500">Pay Directly to Merchant UPI ID</p>
                          <div className="mt-1 flex items-center gap-2">
                            <span className="text-sm font-mono font-semibold text-slate-900 break-all">
                              {session.merchantVpa}
                            </span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('vpa', session.merchantVpa)}
                              aria-label="Copy merchant UPI ID"
                              className="p-1.5 border border-slate-200 rounded-md hover:bg-slate-50"
                            >
                              {copiedKey === 'vpa' ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5 text-slate-600" />
                              )}
                            </button>
                          </div>
                          {session.upiUri && /^upi:\/\/pay\?/i.test(session.upiUri) && (
                            <a
                              href={session.upiUri}
                              className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors"
                            >
                              <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                              Open in UPI App
                            </a>
                          )}
                        </div>

                        <div>
                          <label htmlFor="live-payer-vpa" className="block text-xs font-medium text-slate-700 mb-1">
                            Your UPI ID (Optional)
                          </label>
                          <input
                            id="live-payer-vpa"
                            type="text"
                            value={payerVpa}
                            onChange={(e) => setPayerVpa(e.target.value)}
                            placeholder="yourname@okaxis"
                            className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                          />
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs">
                      <p className="font-semibold text-slate-900">
                        Transfer {formatCurrency(session.amount, session.currency)} via IMPS / NEFT / Wire:
                      </p>
                      <dl className="divide-y divide-slate-200/80">
                        <div className="py-1.5 flex justify-between gap-3">
                          <dt className="text-slate-500">Account Holder</dt>
                          <dd className="font-medium text-slate-900">{session.payoutAccountName || session.merchantName}</dd>
                        </div>
                        <div className="py-1.5 flex justify-between gap-3">
                          <dt className="text-slate-500">Bank</dt>
                          <dd className="font-medium text-slate-900">{session.payoutBankName}</dd>
                        </div>
                        <div className="py-1.5 flex justify-between gap-3">
                          <dt className="text-slate-500">Account / IBAN</dt>
                          <dd className="flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                            <span>{session.payoutAccountNumber}</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('acct', session.payoutAccountNumber)}
                              aria-label="Copy bank account number"
                              className="p-1 bg-white border border-slate-200 rounded"
                            >
                              {copiedKey === 'acct' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                            </button>
                          </dd>
                        </div>
                        <div className="py-1.5 flex justify-between gap-3">
                          <dt className="text-slate-500">IFSC / SWIFT</dt>
                          <dd className="flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                            <span>{session.payoutIfscOrSwift}</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('ifsc', session.payoutIfscOrSwift)}
                              aria-label="Copy IFSC code"
                              className="p-1 bg-white border border-slate-200 rounded"
                            >
                              {copiedKey === 'ifsc' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                            </button>
                          </dd>
                        </div>
                      </dl>
                    </div>
                  )}

                  {/* UTR Submission + Automatic Detection Note */}
                  <div className="pt-4 border-t border-slate-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="live-utr-input" className="block text-xs font-medium text-slate-700">
                        12-Digit Bank UTR / RRN Reference Number
                      </label>
                      <span className="text-[11px] font-medium text-emerald-700">
                        Auto-detecting bank confirmation
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-3">
                      <input
                        id="live-utr-input"
                        type="text"
                        required
                        value={utrInput}
                        onChange={(e) => setUtrInput(e.target.value)}
                        placeholder="e.g. 434298765432"
                        className="flex-1 h-10 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap shrink-0"
                        style={{ backgroundColor: session.accentColor || '#1D4ED8' }}
                      >
                        {submitting ? 'Verifying...' : 'Confirm Payment'}
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500">
                      Pay via UPI QR or Bank Transfer. This page auto-completes as soon as the merchant&apos;s bank credit arrives—or paste your 12-digit UTR above for instant matching.
                    </p>
                  </div>
                </form>
              )}
            </div>
          </section>
        )}

        {session && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
            <span>Support: {session.merchantSupportEmail || session.merchantName}</span>
            <span className="font-mono">Session {session.id}</span>
          </div>
        )}
      </div>
    </div>
  );
}
