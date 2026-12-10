import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Lock,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { LiveServerSessionSummary } from '../lib/consoleApi';
import { extractUtrFromText, formatCurrency, validateUtr } from '../lib/paymentEngine';
import { downloadPaymentReceipt } from '../lib/receiptExport';
import { UpiAppLauncherPanel } from './UpiAppLauncherPanel';

interface LiveSessionCheckoutViewProps {
  sessionId: string;
  embedded?: boolean;
  onExitToConsole?: () => void;
}

const STATUS_RANK: Record<LiveServerSessionSummary['status'], number> = {
  OPEN: 1,
  PENDING_VERIFICATION: 2,
  CONFIRMED: 3,
  REJECTED: 3,
  EXPIRED: 3,
  REFUNDED: 4,
};

function buildReturnUrlWithReceipt(baseUrl: string, session: LiveServerSessionSummary): string {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    parsed.searchParams.set('aegispay_status', 'confirmed');
    parsed.searchParams.set('orderId', session.orderId);
    parsed.searchParams.set('sessionId', session.id);
    if (session.receiptId) {
      parsed.searchParams.set('receiptId', session.receiptId);
    }
    if (session.confirmationId) {
      parsed.searchParams.set('confirmationId', session.confirmationId);
    }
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
      return 'Automatic Gateway Auto-Capture';
    case 'MERCHANT_MANUAL':
      return 'Merchant Receive Confirmation';
    default:
      return 'Verified';
  }
}

function formatTimestamp(iso?: string): string {
  if (!iso) return 'Just now';
  try {
    return new Date(iso).toLocaleString('en-US', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return iso;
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
  const [proofCheckState, setProofCheckState] = useState<'IDLE' | 'CHECKING' | 'VALID' | 'INVALID'>(
    'IDLE'
  );

  const activeSessionIdRef = useRef(sessionId);
  const notifiedSessionIdRef = useRef('');
  const fetchAbortRef = useRef<AbortController | null>(null);

  // Monotonic, session-scoped state updater: prevents stale polls or other sessions from crossing or regressing state
  const applySessionUpdate = useCallback((incoming: LiveServerSessionSummary) => {
    if (!incoming || incoming.id !== activeSessionIdRef.current) return;
    setSession((prev) => {
      if (!prev || prev.id !== incoming.id) return incoming;
      const prevRank = STATUS_RANK[prev.status] || 0;
      const nextRank = STATUS_RANK[incoming.status] || 0;
      if (nextRank < prevRank) {
        return prev;
      }
      if (prevRank === 3 && nextRank === 3 && prev.status !== incoming.status) {
        return prev;
      }
      return {
        ...prev,
        ...incoming,
        receiptId: incoming.receiptId || prev.receiptId,
        confirmationId: incoming.confirmationId || prev.confirmationId,
        confirmationProof: incoming.confirmationProof || prev.confirmationProof,
        refundId: incoming.refundId || prev.refundId,
        refundAmount: incoming.refundAmount || prev.refundAmount,
        refundReason: incoming.refundReason || prev.refundReason,
        refundedAt: incoming.refundedAt || prev.refundedAt,
        upiQrDataUrl: incoming.upiQrDataUrl || prev.upiQrDataUrl,
      };
    });
  }, []);

  const fetchSession = useCallback(
    async (silent = false) => {
      const targetId = activeSessionIdRef.current;
      if (!silent) setLoading(true);
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
      }
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(targetId)}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = (await res.json()) as LiveServerSessionSummary & { error?: string };
        if (targetId !== activeSessionIdRef.current) return;
        if (!res.ok) {
          if (!silent) setLoadError(data.error || 'Payment session not found.');
          return;
        }
        applySessionUpdate(data);
        setLoadError('');
        setCustomerName((prev) => prev || data.customerName || '');
        setCustomerEmail((prev) => prev || data.customerEmail || '');
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        if (!silent && targetId === activeSessionIdRef.current) {
          setLoadError('Unable to reach payment gateway server.');
        }
      } finally {
        if (!silent && targetId === activeSessionIdRef.current) {
          setLoading(false);
        }
      }
    },
    [applySessionUpdate]
  );

  // Reset state cleanly whenever sessionId changes (prevents any cross-session residue)
  useEffect(() => {
    activeSessionIdRef.current = sessionId;
    notifiedSessionIdRef.current = '';
    setSession(null);
    setSubmitError('');
    setUtrInput('');
    setRedirectCountdown(null);
    setRedirectCancelled(false);
    setProofCheckState('IDLE');
    void fetchSession(false);

    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [sessionId, fetchSession]);

  // Real-time Server-Sent Events (SSE) + fallback polling for BOTH OPEN and PENDING_VERIFICATION
  // so payments auto-complete immediately whether or not the buyer typed a UTR
  useEffect(() => {
    if (!session || session.id !== sessionId) return;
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
            applySessionUpdate(payload);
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
  }, [session?.id, session?.status, sessionId, applySessionUpdate, fetchSession]);

  // Notify host website iframe parent strictly ONCE per confirmed/rejected sessionId
  useEffect(() => {
    if (!embedded || !session || session.id !== sessionId) return;
    if (notifiedSessionIdRef.current === session.id) return;
    if (session.status === 'CONFIRMED' || session.status === 'REJECTED') {
      notifiedSessionIdRef.current = session.id;
      try {
        window.parent.postMessage(
          {
            type: session.status === 'CONFIRMED' ? 'aegispay:confirmed' : 'aegispay:rejected',
            sessionId: session.id,
            receipt: {
              sessionId: session.id,
              receiptId: session.receiptId || '',
              confirmationId: session.confirmationId || '',
              orderId: session.orderId,
              amount: session.amount,
              currency: session.currency,
              status: session.status,
              utr: session.submittedUtr,
              verifiedBy: session.verifiedBy,
              verifiedAt: session.verifiedAt,
              gatewayConfirmed: Boolean(session.gatewayConfirmed || session.status === 'CONFIRMED'),
              confirmationProof: session.confirmationProof || '',
            },
          },
          '*'
        );
      } catch {
        // Ignore cross-frame messaging errors
      }
    }
  }, [embedded, session, sessionId]);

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
    setRedirectCountdown(5);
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

  async function handleVerifyGatewayProof() {
    if (!session || !session.confirmationProof) return;
    setProofCheckState('CHECKING');
    try {
      const res = await fetch('/api/v1/receipts/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          confirmationProof: session.confirmationProof,
        }),
      });
      const data = (await res.json()) as { valid?: boolean };
      setProofCheckState(res.ok && data.valid ? 'VALID' : 'INVALID');
    } catch {
      setProofCheckState('INVALID');
    }
  }

  function handleDownloadReceipt() {
    if (!session || session.status !== 'CONFIRMED') return;
    downloadPaymentReceipt({
      receiptId: session.receiptId || `RCPT-${session.orderId}`,
      confirmationId: session.confirmationId || `CNF_${session.id.slice(3, 13).toUpperCase()}`,
      orderId: session.orderId,
      sessionId: session.id,
      amount: session.amount,
      currency: session.currency,
      description: session.description,
      merchantName: session.merchantName,
      merchantVpa: session.merchantVpa,
      merchantSupportEmail: session.merchantSupportEmail,
      customerName: session.customerName || customerName,
      customerEmail: session.customerEmail || customerEmail,
      methodLabel: session.submittedRail === 'BANK_TRANSFER' ? 'Direct Bank Transfer' : 'Direct UPI',
      utr: session.submittedUtr || 'Confirmed',
      verificationSource: verificationSourceLabel(session.verifiedBy),
      confirmedAt: session.verifiedAt || new Date().toISOString(),
      confirmationProof: session.confirmationProof,
    });
  }

  async function handleClaimOrSubmitPayment(e?: React.FormEvent) {
    if (e) e.preventDefault();
    setSubmitError('');

    const rawTrimmed = utrInput.trim();
    let normalizedUtr = '';
    if (rawTrimmed) {
      normalizedUtr = extractUtrFromText(rawTrimmed);
      if (!validateUtr(normalizedUtr)) {
        setSubmitError(
          'Optional UTR must be 12 to 22 alphanumeric characters (or clear it to auto-verify without UTR).'
        );
        return;
      }
      if (normalizedUtr !== rawTrimmed.toUpperCase()) {
        setUtrInput(normalizedUtr);
      }
    }

    const targetId = activeSessionIdRef.current;
    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/sessions/${encodeURIComponent(targetId)}/claim-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          utr: normalizedUtr || undefined,
          rail,
          payerVpa: payerVpa.trim(),
          customerName: customerName.trim(),
          customerEmail: customerEmail.trim(),
        }),
      });
      const data = (await res.json()) as LiveServerSessionSummary & { error?: string };
      if (targetId !== activeSessionIdRef.current) return;
      if (!res.ok) {
        setSubmitError(data.error || 'Could not verify payment status.');
        return;
      }
      applySessionUpdate(data);
    } catch {
      if (targetId === activeSessionIdRef.current) {
        setSubmitError('Network error while checking payment status.');
      }
    } finally {
      if (targetId === activeSessionIdRef.current) {
        setSubmitting(false);
      }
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
          <div className="flex items-center justify-between gap-4 print:hidden">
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
                  {session.status === 'CONFIRMED' && session.receiptId
                    ? session.receiptId
                    : 'Server-Verified Amount'}
                </p>
              </div>
            </div>

            <div className="p-6">
              {/* STATE 0: REFUNDED RECEIPT */}
              {session.status === 'REFUNDED' ? (
                <div className="space-y-5 py-1">
                  <div className="flex items-start gap-3">
                    <RotateCcw className="w-6 h-6 text-slate-700 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h1 className="text-lg font-semibold text-slate-900">
                        Payment Refunded
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        {formatCurrency(session.refundAmount || session.amount, session.currency)} for order{' '}
                        <span className="font-mono font-semibold text-slate-900">{session.orderId}</span>{' '}
                        has been refunded by {session.merchantName}.
                      </p>
                    </div>
                  </div>

                  <div className="bg-slate-50/70 border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                      <span className="text-xs font-semibold text-slate-900">
                        Official Refund Record
                      </span>
                      <span className="text-[11px] font-mono font-semibold text-slate-700">
                        REFUNDED
                      </span>
                    </div>
                    <dl className="divide-y divide-slate-200/70 text-xs">
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Refund Reference</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {session.refundId || 'RFD'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Refunded Amount</dt>
                        <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                          {formatCurrency(session.refundAmount || session.amount, session.currency)}
                        </dd>
                      </div>
                      {session.refundReason && (
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-slate-500">Reason</dt>
                          <dd className="text-slate-900 text-right">{session.refundReason}</dd>
                        </div>
                      )}
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Refunded At</dt>
                        <dd className="font-mono text-slate-700 tabular-nums">
                          {formatTimestamp(session.refundedAt)}
                        </dd>
                      </div>
                      {session.receiptId && (
                        <div className="py-2 flex justify-between gap-4">
                          <dt className="text-slate-500">Original Receipt</dt>
                          <dd className="font-mono text-slate-700">{session.receiptId}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                </div>
              ) : session.status === 'CONFIRMED' ? (
                <div className="space-y-5 py-1">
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
                            ? `Your payment of ${formatCurrency(session.amount, session.currency)} was automatically captured and confirmed by the gateway.`
                            : `Your transfer of ${formatCurrency(session.amount, session.currency)} has been confirmed as received by ${session.merchantName}.`}
                      </p>
                    </div>
                  </div>

                  {/* Official Payment Receipt & Gateway Confirmation Ledger */}
                  <div className="bg-slate-50/70 border border-slate-200 rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-200">
                      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                        <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                        Official Payment Receipt &amp; Gateway Confirmation
                      </span>
                      <span className="text-[11px] font-mono font-semibold text-emerald-700">
                        GATEWAY CONFIRMED
                      </span>
                    </div>

                    <dl className="divide-y divide-slate-200/70 text-xs">
                      <div className="py-2 flex justify-between gap-4 items-center">
                        <dt className="text-slate-500">Receipt Number</dt>
                        <dd className="flex items-center gap-1.5 font-mono font-semibold text-slate-900">
                          <span>{session.receiptId || `RCPT-${session.orderId}`}</span>
                          <button
                            type="button"
                            onClick={() =>
                              copyWithFeedback('rcpt', session.receiptId || `RCPT-${session.orderId}`)
                            }
                            aria-label="Copy receipt number"
                            className="p-1 bg-white border border-slate-200 rounded hover:bg-slate-50 print:hidden"
                          >
                            {copiedKey === 'rcpt' ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3 text-slate-600" />
                            )}
                          </button>
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Gateway Confirmation ID</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {session.confirmationId || 'Confirmed'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Order Reference</dt>
                        <dd className="font-mono text-slate-900">{session.orderId}</dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Bank UTR Reference</dt>
                        <dd className="font-mono font-semibold text-slate-900">
                          {session.submittedUtr || 'Confirmed'}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Verification Source</dt>
                        <dd className="font-mono text-emerald-700 font-medium text-right">
                          {verificationSourceLabel(session.verifiedBy)}
                        </dd>
                      </div>
                      <div className="py-2 flex justify-between gap-4">
                        <dt className="text-slate-500">Confirmed At</dt>
                        <dd className="font-mono text-slate-700 tabular-nums">
                          {formatTimestamp(session.verifiedAt)}
                        </dd>
                      </div>
                      {session.confirmationProof && (
                        <div className="py-2 flex flex-wrap justify-between gap-2 items-center">
                          <dt className="text-slate-500">Gateway Proof Digest</dt>
                          <dd className="flex items-center gap-2 font-mono text-[11px] text-slate-700">
                            <span>{session.confirmationProof.slice(0, 18)}...</span>
                            <button
                              type="button"
                              onClick={() => void handleVerifyGatewayProof()}
                              disabled={proofCheckState === 'CHECKING'}
                              className="px-2 py-0.5 text-[11px] font-sans font-medium bg-white border border-slate-200 rounded hover:bg-slate-100 print:hidden"
                            >
                              {proofCheckState === 'CHECKING'
                                ? 'Checking...'
                                : proofCheckState === 'VALID'
                                  ? 'Verified Authentic'
                                  : proofCheckState === 'INVALID'
                                    ? 'Verification Failed'
                                    : 'Verify Proof'}
                            </button>
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>

                  {!embedded && safeReturnUrl && redirectCountdown !== null && !redirectCancelled && (
                    <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg flex items-center justify-between gap-3 text-xs text-emerald-800 print:hidden">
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

                  <div className="flex flex-wrap items-center gap-2.5 print:hidden">
                    <button
                      type="button"
                      onClick={handleDownloadReceipt}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Download Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                    >
                      <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                      Print Receipt
                    </button>
                    <button
                      type="button"
                      onClick={() => void fetchSession(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                      Refresh Status
                    </button>
                    {safeReturnUrl && (
                      <a
                        href={safeReturnUrl}
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white rounded-lg whitespace-nowrap"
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
                        className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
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
                /* STATE 3: LIVE AUTO-VERIFICATION STREAM (WORKS WITH OR WITHOUT UTR) */
                <div className="space-y-5 py-2">
                  <div className="flex items-start gap-3">
                    <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
                    <div>
                      <h1 className="text-lg font-semibold text-slate-900">
                        Auto-Detecting Payment Confirmation
                      </h1>
                      <p className="text-sm text-slate-600 mt-1">
                        {session.submittedUtr ? (
                          <>
                            UTR <span className="font-mono font-semibold text-slate-900">{session.submittedUtr}</span>{' '}
                            has been received. This screen updates automatically the instant the merchant&apos;s bank credit alert matches or the payment is confirmed.
                          </>
                        ) : (
                          <>
                            We notified <span className="font-medium text-slate-900">{session.merchantName}</span> that you sent{' '}
                            <span className="font-mono font-semibold text-slate-900">
                              {formatCurrency(session.amount, session.currency)}
                            </span>
                            . This screen auto-completes the moment the bank/UPI alert arrives or the merchant clicks confirm—no manual UTR needed.
                          </>
                        )}
                      </p>
                    </div>
                  </div>

                  <dl className="divide-y divide-slate-100 border-y border-slate-200 text-sm">
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Order Reference</dt>
                      <dd className="font-mono text-xs text-slate-900">{session.orderId}</dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Payment Reference / UTR</dt>
                      <dd className="font-mono text-xs font-semibold text-slate-900">
                        {session.submittedUtr || 'Auto-detecting (no UTR required)'}
                      </dd>
                    </div>
                    <div className="py-2.5 flex justify-between gap-4">
                      <dt className="text-slate-500">Verification Status</dt>
                      <dd className="font-mono text-xs text-amber-700 font-medium">
                        Listening for bank / merchant confirmation...
                      </dd>
                    </div>
                  </dl>

                  {!session.submittedUtr && (
                    <form onSubmit={handleClaimOrSubmitPayment} className="space-y-2">
                      <label htmlFor="pending-optional-utr" className="block text-xs font-medium text-slate-600">
                        Optional: Paste 12-Digit UTR or UPI SMS to speed up matching
                      </label>
                      {submitError && (
                        <p role="alert" className="text-xs font-medium text-red-700">
                          {submitError}
                        </p>
                      )}
                      <div className="flex flex-col sm:flex-row gap-2">
                        <input
                          id="pending-optional-utr"
                          type="text"
                          value={utrInput}
                          onChange={(e) => {
                            const val = e.target.value;
                            setUtrInput(val.length > 26 ? extractUtrFromText(val) : val);
                          }}
                          placeholder="Optional UTR or paste bank SMS"
                          className="flex-1 h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <button
                          type="submit"
                          disabled={submitting || !utrInput.trim()}
                          className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 border border-slate-200 rounded-lg hover:bg-slate-200 disabled:opacity-50 whitespace-nowrap"
                        >
                          {submitting ? 'Attaching...' : 'Attach Optional UTR'}
                        </button>
                      </div>
                    </form>
                  )}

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
                /* STATE 4: OPEN CHECKOUT FORM (with live SSE auto-complete listener active & NO mandatory UTR) */
                <form onSubmit={handleClaimOrSubmitPayment} className="space-y-5">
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
                        </div>

                        <UpiAppLauncherPanel
                          vpa={session.merchantVpa}
                          merchantName={session.merchantName}
                          amount={session.amount}
                          currency={session.currency}
                          orderId={session.orderId}
                          qrDataUrl={session.upiQrDataUrl}
                          embedded={embedded}
                          sessionId={session.id}
                          copiedKey={copiedKey}
                          onCopy={copyWithFeedback}
                        />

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

                  {/* No-UTR Auto-Verify Primary Action + Optional UTR Input */}
                  <div className="pt-4 border-t border-slate-200 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        Completed payment on your phone or UPI app?
                      </span>
                      <span className="text-[11px] font-medium text-emerald-700">
                        {session.autoCaptureOnUtr
                          ? 'Auto-capture enabled · No UTR required'
                          : 'Live auto-detection active across all devices'}
                      </span>
                    </div>

                    <button
                      type="submit"
                      disabled={submitting}
                      className="w-full py-2.5 px-5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50"
                      style={{ backgroundColor: session.accentColor || '#1D4ED8' }}
                    >
                      {submitting
                        ? 'Verifying Payment...'
                        : session.autoCaptureOnUtr
                          ? "I've Paid — Auto-Capture & Confirm"
                          : "I've Paid — Auto-Verify Payment"}
                    </button>

                    <div className="pt-1 space-y-1.5">
                      <label htmlFor="live-utr-input" className="block text-[11px] font-medium text-slate-600">
                        Optional: 12-Digit Bank UTR / RRN or Paste UPI SMS (not required)
                      </label>
                      <input
                        id="live-utr-input"
                        type="text"
                        value={utrInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setUtrInput(val.length > 26 ? extractUtrFromText(val) : val);
                        }}
                        placeholder="Leave blank to auto-detect, or paste UTR / SMS"
                        className="w-full h-9 px-3 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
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
