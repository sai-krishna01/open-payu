import { ArrowRight } from 'lucide-react';
import { formatCurrency } from '../lib/paymentEngine';
import type { MerchantConfig, PaymentMethod, TransactionRecord } from '../types/gateway';
import { formatShortDate, methodLabel, TransactionStatusText } from './StatusText';

interface OverviewViewProps {
  config: MerchantConfig;
  transactions: TransactionRecord[];
  bannedCount: number;
  webhookCount: number;
  onNavigate: (tab: 'transactions' | 'checkout' | 'security' | 'developers') => void;
  onInspectTransaction: (tx: TransactionRecord) => void;
}

const ALL_METHODS: PaymentMethod[] = ['CARD', 'UPI', 'NETBANKING', 'WALLET', 'COD'];

export function OverviewView({
  config,
  transactions,
  bannedCount,
  webhookCount,
  onNavigate,
  onInspectTransaction,
}: OverviewViewProps) {
  const captured = transactions.filter((t) => t.status === 'CAPTURED');
  const blocked = transactions.filter((t) => t.status === 'BLOCKED');
  const settledVolume = captured.reduce((sum, t) => sum + t.amount, 0);
  const attemptedNonBlocked = transactions.filter((t) => t.status !== 'BLOCKED');
  const captureRate = attemptedNonBlocked.length
    ? Math.round((captured.length / attemptedNonBlocked.length) * 100)
    : 0;
  const blockedVolume = blocked.reduce((sum, t) => sum + t.amount, 0);

  const methodStats = ALL_METHODS.map((method) => {
    const items = transactions.filter((t) => t.method === method && t.status === 'CAPTURED');
    const volume = items.reduce((sum, t) => sum + t.amount, 0);
    const share = settledVolume > 0 ? Math.round((volume / settledVolume) * 100) : 0;
    return {
      method,
      count: items.length,
      volume,
      share,
      enabled: config.enabledMethods.includes(method),
    };
  });

  const recentTransactions = transactions.slice(0, 6);

  return (
    <div className="space-y-8">
      {/* Page Heading */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
            Gateway Overview
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Real-time settlement volume, payment rail distribution, and active fraud shield activity for{' '}
            <span className="font-medium text-slate-900">{config.brandName}</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('checkout')}
          className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 self-start sm:self-auto"
        >
          Launch Live Checkout
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* 4-Column KPI Strip (single elevation, hairline dividers) */}
      <section
        aria-label="Key gateway metrics"
        className="bg-white border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200"
      >
        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Settled Volume</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {formatCurrency(settledVolume, config.currency)}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {captured.length} captured {captured.length === 1 ? 'payment' : 'payments'}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Authorization & Capture Rate</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {captureRate}%
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            3DS step-up above {formatCurrency(config.threeDsThreshold, config.currency)}
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Fraud Attempts Blocked</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {blocked.length}
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {formatCurrency(blockedVolume, config.currency)} prevented · {bannedCount} banned devices
          </p>
        </div>

        <div className="p-5">
          <p className="text-xs font-medium text-slate-500">Active Payment Rails</p>
          <p className="mt-2 text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {config.enabledMethods.length} / 5
          </p>
          <p className="mt-1.5 text-xs text-slate-500">
            {webhookCount} HMAC-SHA256 webhooks signed
          </p>
        </div>
      </section>

      {/* Main Split: Payment Rail Mix & Security Posture */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Payment Method Mix */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Settlement by Payment Method
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Multi-rail volume across Cards, Dynamic UPI QR, NetBanking, Wallets, and COD
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('developers')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Configure Rails
            </button>
          </div>

          <div className="mt-4 divide-y divide-slate-100">
            {methodStats.map((row) => (
              <div key={row.method} className="py-3.5 space-y-2">
                <div className="flex items-center justify-between gap-4 text-sm">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium text-slate-900">{methodLabel(row.method)}</span>
                    <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                    <span className="text-xs text-slate-500">
                      {row.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <span className="text-xs text-slate-400" aria-hidden="true">·</span>
                    <span className="text-xs text-slate-500 tabular-nums">
                      {row.count} {row.count === 1 ? 'txn' : 'txns'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums text-xs">
                    <span className="text-slate-500">{row.share}%</span>
                    <span className="font-medium text-slate-900">
                      {formatCurrency(row.volume, config.currency)}
                    </span>
                  </div>
                </div>
                <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-200"
                    style={{
                      width: `${Math.max(row.share, row.volume > 0 ? 3 : 0)}%`,
                      backgroundColor: row.enabled ? config.accentColor : '#94A3B8',
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Active Security & Compliance Guardrails */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Active Security Guardrails
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live policy parameters enforced on every checkout
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('security')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              Edit Rules
            </button>
          </div>

          <dl className="mt-4 divide-y divide-slate-100 text-sm">
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">Card Tokenization Vault</dt>
              <dd className="font-mono text-xs text-emerald-700 font-medium">PCI-Safe Masked PAN</dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">3-D Secure 2.0 Threshold</dt>
              <dd className="font-mono text-xs text-slate-900 tabular-nums">
                {formatCurrency(config.threeDsThreshold, config.currency)}
              </dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">Transaction Ceiling</dt>
              <dd className="font-mono text-xs text-slate-900 tabular-nums">
                {formatCurrency(config.maxTransactionAmount, config.currency)}
              </dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">Device Velocity Limit</dt>
              <dd className="font-mono text-xs text-slate-900 tabular-nums">
                {config.velocityLimitPerMin} attempts / min
              </dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">Blocked Card BINs</dt>
              <dd className="font-mono text-xs text-slate-900 tabular-nums">
                {config.blockedBins.length ? config.blockedBins.join(', ') : 'None'}
              </dd>
            </div>
            <div className="py-3 flex items-center justify-between gap-4">
              <dt className="text-slate-600">Webhook Verification</dt>
              <dd className="font-mono text-xs text-slate-900">HMAC-SHA256 + SSRF Guard</dd>
            </div>
          </dl>
        </section>
      </div>

      {/* Recent Transactions Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Transactions</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Latest payment attempts with risk evaluation and reconciliation status
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('transactions')}
            className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
          >
            View Full Ledger
          </button>
        </div>

        {recentTransactions.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <p className="text-sm font-medium text-slate-900">No transactions yet</p>
            <p className="text-xs text-slate-500">
              Run a Card, UPI QR, NetBanking, Wallet, or COD payment in the Hosted Checkout to see records here.
            </p>
            <button
              type="button"
              onClick={() => onNavigate('checkout')}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors"
            >
              Create First Payment
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-6 pr-4">Order</th>
                  <th className="py-3 px-4">Customer</th>
                  <th className="py-3 px-4">Method & Instrument</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Risk</th>
                  <th className="py-3 px-4 text-right">Amount</th>
                  <th className="py-3 pl-4 pr-6 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {recentTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 pl-6 pr-4">
                      <div className="font-mono text-xs font-medium text-slate-900">
                        {tx.orderId}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 tabular-nums">
                        {formatShortDate(tx.createdAt)}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-sm font-medium text-slate-900">{tx.customerName}</div>
                      <div className="text-xs text-slate-500">{tx.customerEmail}</div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="text-xs font-medium text-slate-700">
                        {methodLabel(tx.method)}
                      </div>
                      <div className="text-xs text-slate-500 font-mono truncate max-w-[230px]">
                        {tx.instrumentSummary}
                      </div>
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
                        {tx.riskScore}/100
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-sm font-medium text-slate-900 tabular-nums whitespace-nowrap">
                      {formatCurrency(tx.amount, tx.currency)}
                    </td>
                    <td className="py-3 pl-4 pr-6 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectTransaction(tx)}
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
      </section>
    </div>
  );
}
