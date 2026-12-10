import type { LiveServerSessionSummary } from './consoleApi';
import type { TransactionRecord, TransactionStatus } from '../types/gateway';

/**
 * Maps a server-verified checkout session into a TransactionRecord so
 * real website/app/link payments automatically appear in Overview & Transactions.
 */
export function mapServerSessionToTransaction(
  session: LiveServerSessionSummary,
  ownerId: string
): TransactionRecord {
  let status: TransactionStatus = 'INITIATED';
  if (session.status === 'CONFIRMED') status = 'CAPTURED';
  else if (session.status === 'REFUNDED') status = 'REFUNDED';
  else if (session.status === 'REJECTED' || session.status === 'EXPIRED') status = 'FAILED';

  const method = session.submittedRail === 'BANK_TRANSFER' ? 'NETBANKING' : 'UPI';
  const railLabel =
    session.submittedRail === 'BANK_TRANSFER'
      ? `Direct Bank Transfer · ${session.payoutBankName || 'Merchant Bank'}`
      : `Direct UPI QR · ${session.merchantVpa}`;

  const verificationReason =
    session.status === 'REFUNDED'
      ? `Refunded by merchant (${session.refundId || 'RFD'})${session.refundReason ? ` — ${session.refundReason}` : ''}`
      : session.status === 'CONFIRMED'
        ? session.verifiedBy === 'BANK_ALERT_MATCH'
          ? 'Verified automatically via real-time Bank Credit Alert match (UTR + exact amount)'
          : session.verifiedBy === 'BANK_ALERT_ORDER_MATCH'
            ? 'Verified automatically via Bank Credit Alert Order ID + exact amount match'
            : session.verifiedBy === 'BANK_ALERT_AMOUNT_MATCH'
              ? 'Verified automatically via Bank Credit Alert exact amount match'
              : session.verifiedBy === 'SANDBOX_AUTO_CAPTURE'
                ? 'Auto-captured and confirmed automatically by gateway'
                : 'Verified and confirmed manually by merchant in console'
        : session.status === 'PENDING_VERIFICATION'
          ? session.submittedUtr
            ? 'Customer submitted UTR — awaiting matching bank credit alert or merchant approval'
            : 'Customer marked payment as sent — awaiting automatic bank alert or 1-click merchant confirmation'
          : session.status === 'REJECTED'
            ? 'Payment reference rejected by merchant (no matching bank credit found)'
            : 'Server-locked checkout session awaiting customer transfer';

  return {
    id: session.id,
    ownerId,
    orderId: session.orderId,
    amount: session.amount,
    currency: session.currency,
    method,
    status,
    customerName: session.customerName || 'Website Customer',
    customerEmail: session.customerEmail || 'direct-checkout@customer',
    instrumentSummary: railLabel,
    tokenId: session.id,
    utr: session.submittedUtr || '',
    riskScore: session.status === 'REJECTED' ? 75 : 6,
    riskDecision: 'ALLOW',
    riskReasons: [verificationReason],
    deviceFingerprint: 'server_verified_session',
    threeDsStatus: 'NOT_REQUIRED',
    webhookStatus:
      session.status === 'CONFIRMED' ||
      session.status === 'REFUNDED' ||
      session.status === 'REJECTED'
        ? 'DELIVERED'
        : 'PENDING',
    createdAt: session.createdAt,
    updatedAt: session.refundedAt || session.verifiedAt || session.createdAt,
  };
}

/**
 * Merges live server checkout sessions with local/Firestore transactions,
 * prioritizing real server verification status when an orderId or sessionId matches.
 */
export function mergeServerSessionsIntoLedger(
  localTransactions: TransactionRecord[],
  serverSessions: LiveServerSessionSummary[],
  ownerId: string
): TransactionRecord[] {
  // Include sessions where the customer has claimed payment, submitted a UTR, or reached a terminal state
  const meaningfulSessions = serverSessions.filter(
    (s) =>
      s.status === 'PENDING_VERIFICATION' ||
      s.status === 'CONFIRMED' ||
      s.status === 'REFUNDED' ||
      s.status === 'REJECTED'
  );

  const serverMapped = meaningfulSessions.map((s) =>
    mapServerSessionToTransaction(s, ownerId)
  );
  const serverIds = new Set(serverMapped.map((t) => t.id));
  const serverOrderIds = new Set(serverMapped.map((t) => t.orderId));

  const remainingLocal = localTransactions.filter(
    (tx) => !serverIds.has(tx.id) && !serverOrderIds.has(tx.orderId)
  );

  return [...serverMapped, ...remainingLocal].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}
