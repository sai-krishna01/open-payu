import { useEffect, useMemo, useState } from 'react';
import { Ban, CheckCircle2, RotateCcw, Search, ShieldCheck, X, XCircle } from 'lucide-react';
import type { LiveServerSessionSummary } from '../lib/consoleApi';
import { canTransitionStatus, formatCurrency, validateUtr } from '../lib/paymentEngine';
import type { PaymentMethod, TransactionRecord, TransactionStatus } from '../types/gateway';
import {
  formatShortDate,
  methodLabel,
  RiskDecisionText,
  TransactionStatusText,
} from './StatusText';

interface TransactionsViewProps {
  transactions: TransactionRecord[];
  selectedTx: TransactionRecord | null;
  onSelectTx: (tx: TransactionRecord | null) => void;
  onRefundTx: (
    tx: TransactionRecord,
    reason?: string
  ) => Promise<{ ok: boolean; refundId?: string; error?: string }>;
  onCaptureUtr: (tx: TransactionRecord, utr: string) => Promise<void>;
  onRejectTx: (tx: TransactionRecord) => Promise<void>;
  onBanDevice: (fingerprint: string, reason: string) => Promise<void>;
  bannedFingerprints: string[];
  onGoToCheckout: () => void;
}

type StatusFilter = 'ALL' | 'CAPTURED' | 'PENDING' | 'BLOCKED' | 'REFUNDED';

export function TransactionsView({
  transactions,
  selectedTx,
  onSelectTx,
  onRefundTx,
  onCaptureUtr,
  onRejectTx,
  onBanDevice,
  bannedFingerprints,
  onGoToCheckout,
}: TransactionsViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [methodFilter, setMethodFilter] = useState<'ALL' | PaymentMethod>('ALL');
  const [manualUtr, setManualUtr] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [drawerMessage, setDrawerMessage] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  // Authoritative Payment & Refund Status Verifier state
  const [verifyQuery, setVerifyQuery] = useState('');
  const [verifyingStatus, setVerifyingStatus] = useState(false);
  const [verifyError, setVerifyError] = useState('');
  const [verifiedPayment, setVerifiedPayment] = useState<LiveServerSessionSummary | null>(null);
  const [verifyNotFound, setVerifyNotFound] = useState(false);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (statusFilter === 'CAPTURED' && tx.status !== 'CAPTURED') return false;
      if (statusFilter === 'PENDING' && tx.status !== 'INITIATED' && tx.status !== 'PENDING_3DS') return false;
      if (statusFilter === 'BLOCKED' && tx.status !== 'BLOCKED' && tx.status !== 'FAILED') return false;
      if (statusFilter === 'REFUNDED' && tx.status !== 'REFUNDED') return false;
      if (methodFilter !== 'ALL' && tx.method !== methodFilter) return false;
      if (!q) return true;
      return (
        tx.orderId.toLowerCase().includes(q) ||
        tx.customerName.toLowerCase().includes(q) ||
        tx.customerEmail.toLowerCase().includes(q) ||
        tx.instrumentSummary.toLowerCase().includes(q) ||
        tx.utr.toLowerCase().includes(q) ||
        tx.deviceFingerprint.toLowerCase().includes(q)
      );
    });
  }, [transactions, searchQuery, statusFilter, methodFilter]);

  const activeSelected = selectedTx
    ? transactions.find((t) => t.id === selectedTx.id) || selectedTx
    : null;

  useEffect(() => {
    if (activeSelected) {
      setManualUtr(activeSelected.utr || '');
      setRefundReason('');
    } else {
      setManualUtr('');
      setRefundReason('');
    }
  }, [activeSelected?.id]);

  async function handleVerifyStatusLookup(e: React.FormEvent) {
    e.preventDefault();
    const q = verifyQuery.trim();
    if (!q) return;
    setVerifyingStatus(true);
    setVerifyError('');
    setVerifyNotFound(false);
    setVerifiedPayment(null);
    try {
      const res = await fetch(`/api/v1/payments/verify?q=${encodeURIComponent(q)}`, {
        cache: 'no-store',
      });
      const data = (await res.json()) as {
        found?: boolean;
        payment?: LiveServerSessionSummary;
        error?: string;
      };
      if (!res.ok) {
        setVerifyError(data.error || 'Could not verify payment status.');
        return;
      }
      if (!data.found || !data.payment) {
        setVerifyNotFound(true);
        return;
      }
      setVerifiedPayment(data.payment);
    } catch {
      setVerifyError('Network error while checking payment status.');
    } finally {
      setVerifyingStatus(false);
    }
  }

  async function handleRefund() {
    if (!activeSelected) return;
    setBusyAction(true);
    setDrawerMessage('');
    try {
      const res = await onRefundTx(activeSelected, refundReason);
      if (!res.ok) {
        setDrawerMessage(res.error || 'Refund could not be processed.');
        return;
      }
      setRefundReason('');
      setDrawerMessage(
        res.refundId
          ? `Refund ${res.refundId} persisted on gateway and signed payment.refunded webhook dispatched.`
          : 'Refund issued and HMAC-SHA256 webhook dispatched.'
      );
      if (verifiedPayment && verifiedPayment.id === activeSelected.id) {
        setVerifiedPayment((prev) =>
          prev
            ? {
                ...prev,
                status: 'REFUNDED',
                refundId: res.refundId || prev.refundId,
                refundReason: refundReason.trim() || 'Merchant issued full refund',
              }
            : prev
        );
      }
    } finally {
      setBusyAction(false);
    }
  }

  async function handleManualUtrCapture() {
    if (!activeSelected) return;
    const trimmed = manualUtr.trim().toUpperCase();
    if (trimmed && !validateUtr(trimmed)) {
      setDrawerMessage('Enter a valid 12 to 22 character bank UTR/RRN, or leave blank to confirm receipt.');
      return;
    }
    if (!trimmed && !activeSelected.id.startsWith('cs_')) {
      setDrawerMessage('Enter a valid 12 to 22 character bank UTR or RRN reference.');
      return;
    }
    setBusyAction(true);
    setDrawerMessage('');
    try {
      await onCaptureUtr(activeSelected, trimmed);
      setDrawerMessage('Payment confirmed as received — marked Captured and signed webhook dispatched.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleRejectPayment() {
    if (!activeSelected) return;
    setBusyAction(true);
    setDrawerMessage('');
    try {
      await onRejectTx(activeSelected);
      setDrawerMessage('Payment rejected as not received and marked Failed.');
    } finally {
      setBusyAction(false);
    }
  }

  async function handleBanFromTx() {
    if (!activeSelected) return;
    setBusyAction(true);
    setDrawerMessage('');
    try {
      await onBanDevice(
        activeSelected.deviceFingerprint,
        `Blocked from transaction ${activeSelected.orderId}`
      );
      setDrawerMessage('Device fingerprint added to fraud blocklist.');
    } finally {
      setBusyAction(false);
    }
  }

  const filterButtons: { id: StatusFilter; label: string }[] = [
    { id: 'ALL', label: 'All' },
    { id: 'CAPTURED', label: 'Captured' },
    { id: 'PENDING', label: 'Pending' },
    { id: 'BLOCKED', label: 'Blocked' },
    { id: 'REFUNDED', label: 'Refunded' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Transactions & Reconciliation
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Audit tokenized card charges, reconcile UPI bank UTR references, issue refunds, and inspect fraud scores.
          </p>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums">
          Showing {filtered.length} of {transactions.length} records
        </div>
      </div>

      {/* Authoritative Live Payment & Refund Status Verifier */}
      <section
        aria-label="Verify payment and refund status"
        className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-700 shrink-0" aria-hidden="true" />
            <h2 className="text-xs font-semibold text-slate-900">
              Verify Live Payment &amp; Refund Status
            </h2>
          </div>
          <span className="text-[11px] text-slate-500">
            Lookup by Order ID, Session ID, Receipt ID, Refund ID, or UTR
          </span>
        </div>

        <form onSubmit={handleVerifyStatusLookup} className="flex flex-col sm:flex-row gap-2.5">
          <label className="sr-only" htmlFor="verify-status-input">
            Order ID, Session ID, Receipt ID, or UTR to verify
          </label>
          <input
            id="verify-status-input"
            type="text"
            value={verifyQuery}
            onChange={(e) => setVerifyQuery(e.target.value)}
            placeholder="e.g. ORD_..., cs_..., RCPT-..., RFD_..., or UTR"
            className="flex-1 h-9 px-3 text-xs font-mono text-slate-900 placeholder:text-slate-400 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            disabled={verifyingStatus || !verifyQuery.trim()}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
          >
            {verifyingStatus ? 'Checking...' : 'Verify Status'}
          </button>
        </form>

        {verifyError && (
          <p role="alert" className="text-xs font-medium text-red-700">
            {verifyError}
          </p>
        )}
        {verifyNotFound && (
          <p className="text-xs text-slate-600">
            No server payment session found matching <span className="font-mono font-medium">{verifyQuery}</span>.
          </p>
        )}
        {verifiedPayment && (
          <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span className="font-mono font-semibold text-slate-900">{verifiedPayment.orderId}</span>
              <span className="font-mono font-semibold text-slate-900 tabular-nums">
                {formatCurrency(verifiedPayment.amount, verifiedPayment.currency)}
              </span>
              <span
                className={`font-mono font-semibold ${
                  verifiedPayment.status === 'CONFIRMED'
                    ? 'text-emerald-700'
                    : verifiedPayment.status === 'REFUNDED'
                      ? 'text-slate-700'
                      : verifiedPayment.status === 'REJECTED' || verifiedPayment.status === 'EXPIRED'
                        ? 'text-red-700'
                        : 'text-amber-700'
                }`}
              >
                {verifiedPayment.status}
              </span>
              {verifiedPayment.receiptId && (
                <span className="font-mono text-slate-600">Receipt: {verifiedPayment.receiptId}</span>
              )}
              {verifiedPayment.refundId && (
                <span className="font-mono text-slate-700">
                  Refund: {verifiedPayment.refundId}
                  {verifiedPayment.refundReason ? ` (${verifiedPayment.refundReason})` : ''}
                </span>
              )}
            </div>
            {transactions.find((t) => t.id === verifiedPayment.id) && (
              <button
                type="button"
                onClick={() => {
                  const found = transactions.find((t) => t.id === verifiedPayment.id);
                  if (found) {
                    setDrawerMessage('');
                    onSelectTx(found);
                  }
                }}
                className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
              >
                Inspect / Refund
              </button>
            )}
          </div>
        )}
      </section>

      {/* Filter Toolbar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Filter transactions by status"
            className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {filterButtons.map((btn) => (
              <button
                key={btn.id}
                type="button"
                onClick={() => setStatusFilter(btn.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === btn.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <label className="sr-only" htmlFor="tx-method-filter">
            Filter by payment method
          </label>
          <select
            id="tx-method-filter"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value as 'ALL' | PaymentMethod)}
            className="h-9 px-3 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          >
            <option value="ALL">All Payment Rails</option>
            <option value="CARD">Cards</option>
            <option value="UPI">UPI QR</option>
            <option value="NETBANKING">NetBanking</option>
            <option value="WALLET">Wallets</option>
            <option value="COD">Cash on Delivery</option>
          </select>
        </div>

        <div className="relative w-full lg:w-72">
          <Search
            className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <label className="sr-only" htmlFor="tx-search-input">
            Search transactions
          </label>
          <input
            id="tx-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search order ID, email, UTR..."
            className="w-full h-9 pl-9 pr-3 text-xs text-slate-900 placeholder:text-slate-400 bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
        </div>
      </div>

      {/* Ledger Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">No matching transactions</p>
            <p className="text-xs text-slate-500">
              Adjust your search filters or initiate a new payment in Hosted Checkout.
            </p>
            <button
              type="button"
              onClick={onGoToCheckout}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors"
            >
              Open Hosted Checkout
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-5 pr-4">Order & Time</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Rail & Instrument</th>
                  <th className="py-3 px-4">UTR / Auth Ref</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Risk</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 pl-4 pr-5 text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((tx) => (
                  <tr
                    key={tx.id}
                    className={`hover:bg-slate-50/90 transition-colors ${
                      activeSelected?.id === tx.id ? 'bg-blue-50/40' : ''
                    }`}
                  >
                    <td className="py-3 pl-5 pr-4">
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {tx.orderId}
                      </div>
                      <div className="text-xs text-slate-500 tabular-nums mt-0.5">
                        {formatShortDate(tx.createdAt)}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-sm font-medium text-slate-900">{tx.customerName}</div>
                      <div className="text-xs text-slate-500">{tx.customerEmail}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-xs font-medium text-slate-800">
                        {methodLabel(tx.method)}
                      </div>
                      <div className="text-xs text-slate-500 font-mono truncate max-w-[210px]">
                        {tx.instrumentSummary}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                      {tx.utr || '—'}
                    </td>
                    <td className="py-3 px-4">
                      <TransactionStatusText status={tx.status} />
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs tabular-nums">
                      <span
                        className={
                          tx.riskScore >= 80
                            ? 'text-red-700 font-semibold'
                            : tx.riskScore >= 40
                            ? 'text-amber-700 font-medium'
                            : 'text-slate-600'
                        }
                      >
                        {tx.riskScore}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm font-medium text-slate-900 tabular-nums whitespace-nowrap">
                      {formatCurrency(tx.amount, tx.currency)}
                    </td>
                    <td className="py-3 pl-4 pr-5 text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerMessage('');
                          setManualUtr(tx.utr || '');
                          onSelectTx(tx);
                        }}
                        aria-label={`Inspect transaction ${tx.orderId}`}
                        className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                      >
                        Inspect
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Transaction Inspection Slide-Over Drawer */}
      {activeSelected && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-950/35"
          role="dialog"
          aria-modal="true"
          aria-labelledby="tx-drawer-title"
        >
          <div className="w-full max-w-lg bg-white h-full border-l border-slate-200 flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div>
                <h2 id="tx-drawer-title" className="text-base font-semibold text-slate-900 font-mono">
                  {activeSelected.orderId}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Transaction ID: {activeSelected.id}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectTx(null)}
                aria-label="Close transaction details"
                className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-6 space-y-6">
              <div className="flex items-baseline justify-between gap-4 pb-5 border-b border-slate-200">
                <div>
                  <p className="text-xs text-slate-500">Transaction Amount</p>
                  <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
                    {formatCurrency(activeSelected.amount, activeSelected.currency)}
                  </p>
                </div>
                <TransactionStatusText status={activeSelected.status as TransactionStatus} />
              </div>

              {drawerMessage && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800">
                  {drawerMessage}
                </div>
              )}

              <dl className="divide-y divide-slate-100 text-sm">
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Customer</dt>
                  <dd className="text-right text-slate-900 font-medium">
                    {activeSelected.customerName}
                    <div className="text-xs text-slate-500 font-normal">
                      {activeSelected.customerEmail}
                    </div>
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Payment Rail</dt>
                  <dd className="text-slate-900 font-medium">{methodLabel(activeSelected.method)}</dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Instrument</dt>
                  <dd className="font-mono text-xs text-slate-900 text-right">
                    {activeSelected.instrumentSummary}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Vault Token</dt>
                  <dd className="font-mono text-xs text-slate-700">
                    {activeSelected.tokenId || 'Not vaulted'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Bank UTR / Auth Code</dt>
                  <dd className="font-mono text-xs text-slate-900">
                    {activeSelected.utr || 'Awaiting attribution'}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">3-D Secure Status</dt>
                  <dd className="font-mono text-xs text-slate-900">{activeSelected.threeDsStatus}</dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Risk Score & Decision</dt>
                  <dd className="flex items-center gap-2 font-mono text-xs">
                    <span className="tabular-nums text-slate-900">{activeSelected.riskScore}/100</span>
                    <span className="text-slate-300" aria-hidden="true">·</span>
                    <RiskDecisionText decision={activeSelected.riskDecision} />
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Device Fingerprint</dt>
                  <dd className="font-mono text-xs text-slate-700">
                    {activeSelected.deviceFingerprint}
                  </dd>
                </div>
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Webhook Outbox</dt>
                  <dd className="font-mono text-xs text-slate-900">{activeSelected.webhookStatus}</dd>
                </div>
              </dl>

              {/* Fraud Evaluation Factors */}
              <div className="pt-2 space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">Security Evaluation Trail</h3>
                <ul className="space-y-1.5 text-xs text-slate-600 list-disc pl-4">
                  {activeSelected.riskReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>

              {/* Manual Bank Receipt Verification (if INITIATED) */}
              {activeSelected.status === 'INITIATED' && (
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">
                      Bank Receipt Verification
                    </h3>
                    <p className="text-xs text-slate-600 mt-1">
                      {activeSelected.utr
                        ? `Customer submitted reference ${activeSelected.utr}. Confirm this exact amount landed in your bank SMS or UPI app before approving.`
                        : 'Customer marked payment as sent without typing a UTR. Confirm the credit landed in your bank/UPI app and click Approve & Capture (UTR optional).'}
                    </p>
                  </div>
                  <div className="space-y-2.5">
                    <label className="sr-only" htmlFor="drawer-utr-input">
                      Optional Bank UTR Reference
                    </label>
                    <input
                      id="drawer-utr-input"
                      type="text"
                      value={manualUtr}
                      onChange={(e) => setManualUtr(e.target.value)}
                      placeholder="Optional 12-digit UTR (e.g. 434291847999)"
                      className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={handleManualUtrCapture}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Approve &amp; Capture
                      </button>
                      <button
                        type="button"
                        disabled={busyAction}
                        onClick={handleRejectPayment}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
                      >
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        Reject (Not Received)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Server-Backed Refund Reason Box (if CAPTURED) */}
              {canTransitionStatus(activeSelected.status, 'REFUNDED') && (
                <div className="pt-4 border-t border-slate-200 space-y-2">
                  <label htmlFor="drawer-refund-reason" className="block text-xs font-semibold text-slate-900">
                    Refund Reason (Optional)
                  </label>
                  <input
                    id="drawer-refund-reason"
                    type="text"
                    maxLength={160}
                    value={refundReason}
                    onChange={(e) => setRefundReason(e.target.value)}
                    placeholder="e.g. Customer requested cancellation"
                    className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                disabled={busyAction || bannedFingerprints.includes(activeSelected.deviceFingerprint)}
                onClick={handleBanFromTx}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                {bannedFingerprints.includes(activeSelected.deviceFingerprint)
                  ? 'Device Already Banned'
                  : 'Ban Device'}
              </button>

              {canTransitionStatus(activeSelected.status, 'REFUNDED') && (
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={handleRefund}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  {busyAction ? 'Processing Refund...' : 'Issue Full Refund'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
