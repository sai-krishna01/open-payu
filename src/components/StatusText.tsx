import {
  Ban,
  CheckCircle2,
  Clock,
  RotateCcw,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type { PaymentMethod, RiskDecision, TransactionStatus } from '../types/gateway';

export function TransactionStatusText({ status }: { status: TransactionStatus }) {
  switch (status) {
    case 'CAPTURED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Captured
        </span>
      );
    case 'PENDING_3DS':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          3DS Pending
        </span>
      );
    case 'INITIATED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Initiated
        </span>
      );
    case 'BLOCKED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <Ban className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Blocked
        </span>
      );
    case 'REFUNDED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Refunded
        </span>
      );
    case 'EXPIRED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Expired
        </span>
      );
    case 'FAILED':
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          Failed
        </span>
      );
  }
}

export function RiskDecisionText({ decision }: { decision: RiskDecision }) {
  if (decision === 'BLOCK') {
    return <span className="text-xs font-medium text-red-700">Block</span>;
  }
  if (decision === 'CHALLENGE_3DS') {
    return <span className="text-xs font-medium text-amber-700">Challenge 3DS</span>;
  }
  return <span className="text-xs font-medium text-emerald-700">Allow</span>;
}

export function methodLabel(method: PaymentMethod): string {
  switch (method) {
    case 'CARD':
      return 'Card';
    case 'UPI':
      return 'UPI QR';
    case 'NETBANKING':
      return 'NetBanking';
    case 'WALLET':
      return 'Wallet';
    case 'COD':
      return 'Cash on Delivery';
  }
}

export function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}
