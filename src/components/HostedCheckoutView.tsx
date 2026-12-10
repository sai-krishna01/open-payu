import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  Lock,
  Printer,
  QrCode,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Truck,
  Wallet,
} from 'lucide-react';
import { merchantApiFetch, type LiveServerSessionSummary } from '../lib/consoleApi';
import { downloadPaymentReceipt } from '../lib/receiptExport';
import {
  detectCardNetwork,
  extractBin,
  extractUtrFromText,
  formatCardDisplay,
  formatCurrency,
  generateOrderId,
  lookupBinIssuer,
  luhnCheck,
  sanitizeDigits,
  validateCvc,
  validateExpiry,
  validateUtr,
  type PaymentLinkPayload,
} from '../lib/paymentEngine';
import { evaluateRisk } from '../lib/securityEngine';
import type {
  CheckoutSessionDraft,
  Currency,
  MerchantConfig,
  PaymentMethod,
  TransactionRecord,
} from '../types/gateway';
import { methodLabel } from './StatusText';
import { UpiAppLauncherPanel } from './UpiAppLauncherPanel';

interface HostedCheckoutViewProps {
  config: MerchantConfig;
  currentFingerprint: string;
  bannedFingerprints: string[];
  recentAttemptsFromDevice: number;
  onRecordTransaction: (tx: TransactionRecord) => Promise<void>;
  onComplete3dsTransaction: (
    txId: string,
    authCode: string,
    success: boolean
  ) => Promise<void>;
  onInspectTransaction: (tx: TransactionRecord) => void;
  standaloneMode?: boolean;
  initialSession?: PaymentLinkPayload | null;
  onExitStandalone?: () => void;
  onServerSessionsChanged?: () => void;
}

const NETBANKING_BANKS = [
  'HDFC Bank',
  'ICICI Bank',
  'State Bank of India',
  'Axis Bank',
  'Kotak Mahindra Bank',
  'Chase Commercial',
];

const WALLET_PROVIDERS = [
  'Google Pay Tokenized',
  'Apple Pay Express',
  'PhonePe Wallet',
  'Paytm Wallet',
  'Amazon Pay Balance',
];

export function HostedCheckoutView({
  config,
  currentFingerprint,
  bannedFingerprints,
  recentAttemptsFromDevice,
  onRecordTransaction,
  onComplete3dsTransaction,
  onInspectTransaction,
  standaloneMode = false,
  initialSession = null,
  onExitStandalone,
  onServerSessionsChanged,
}: HostedCheckoutViewProps) {
  const [draft, setDraft] = useState<CheckoutSessionDraft>(() =>
    initialSession
      ? {
          orderId: initialSession.orderId,
          amount: initialSession.amount,
          currency: initialSession.currency,
          customerName: initialSession.customerName || '',
          customerEmail: initialSession.customerEmail || '',
          description: initialSession.description,
        }
      : {
          orderId: generateOrderId('ORD'),
          amount: 4999,
          currency: config.currency,
          customerName: 'Vikram Sharma',
          customerEmail: 'vikram.sharma@example.com',
          description: 'Enterprise SaaS Annual Subscription',
        }
  );

  const availableMethods = config.enabledMethods.length
    ? config.enabledMethods
    : (['CARD'] as PaymentMethod[]);

  const [selectedMethod, setSelectedMethod] = useState<PaymentMethod>(() => {
    if (standaloneMode && availableMethods.includes('UPI')) {
      return 'UPI';
    }
    return availableMethods[0];
  });
  const [sessionSecondsLeft, setSessionSecondsLeft] = useState(480);

  // Sync draft when a new payment link payload is opened
  useEffect(() => {
    if (!initialSession) return;
    setDraft({
      orderId: initialSession.orderId,
      amount: initialSession.amount,
      currency: initialSession.currency,
      customerName: initialSession.customerName || '',
      customerEmail: initialSession.customerEmail || '',
      description: initialSession.description,
    });
    if (standaloneMode && availableMethods.includes('UPI')) {
      setSelectedMethod('UPI');
    }
    setCompletedTx(null);
    setPending3ds(null);
    setFormError('');
    setUpiUtr('');
    setBankTransferUtr('');
    setSessionSecondsLeft(480);
  }, [initialSession, standaloneMode]);

  // Card inputs (pre-filled with standard Visa test card in console sandbox mode only)
  const [cardHolder, setCardHolder] = useState(initialSession?.customerName || 'Vikram Sharma');
  const [cardNumber, setCardNumber] = useState(() =>
    standaloneMode ? '' : '4242 4242 4242 4242'
  );
  const [cardExpiry, setCardExpiry] = useState('12/29');
  const [cardCvc, setCardCvc] = useState('842');

  // UPI & live cross-device server session state
  const [liveCheckoutSession, setLiveCheckoutSession] = useState<LiveServerSessionSummary | null>(null);
  const [upiQrDataUrl, setUpiQrDataUrl] = useState('');
  const [upiPayerVpa, setUpiPayerVpa] = useState('');
  const [upiUtr, setUpiUtr] = useState('');
  const [copiedKey, setCopiedKey] = useState<string>('');

  // NetBanking / Direct Bank Transfer state
  const hasDirectBankDetails = Boolean(
    config.payoutAccountNumber.trim() && config.payoutBankName.trim()
  );
  const [bankMode, setBankMode] = useState<'DIRECT_TRANSFER' | 'NETBANKING'>(
    hasDirectBankDetails ? 'DIRECT_TRANSFER' : 'NETBANKING'
  );
  const [bankTransferUtr, setBankTransferUtr] = useState('');
  const [selectedBank, setSelectedBank] = useState(NETBANKING_BANKS[0]);
  const [selectedWallet, setSelectedWallet] = useState(WALLET_PROVIDERS[0]);

  // Checkout lifecycle state
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [pending3ds, setPending3ds] = useState<{
    txId: string;
    challengeId: string;
    orderId: string;
    maskedCard: string;
    tokenId: string;
    instrumentSummary: string;
    demoOtpHint?: string;
  } | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [otpError, setOtpError] = useState('');
  const [completedTx, setCompletedTx] = useState<TransactionRecord | null>(null);
  const [receiptMeta, setReceiptMeta] = useState<{
    receiptId: string;
    confirmationId: string;
    confirmationProof: string;
    verifiedBy: string;
  } | null>(null);
  const [simulatingBankSms, setSimulatingBankSms] = useState(false);
  const [bankSmsNotice, setBankSmsNotice] = useState('');

  // Keep selected method valid when merchant toggles methods
  useEffect(() => {
    if (!availableMethods.includes(selectedMethod)) {
      setSelectedMethod(availableMethods[0]);
    }
  }, [availableMethods, selectedMethod]);

  // Countdown timer for active checkout session
  useEffect(() => {
    if (completedTx) return;
    const id = window.setInterval(() => {
      setSessionSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, [completedTx]);

  // Live real-time SSE + fallback polling when a server-verified UPI / Bank Transfer receipt is awaiting confirmation
  useEffect(() => {
    if (!completedTx || completedTx.status !== 'INITIATED' || !completedTx.id.startsWith('cs_')) {
      return;
    }
    const sessionId = completedTx.id;
    let active = true;

    const handleSessionPayload = (data: Partial<LiveServerSessionSummary>) => {
      if (!active || (data.id && data.id !== sessionId)) return;
      if (data.status === 'CONFIRMED') {
        setCompletedTx((prev) =>
          prev && prev.id === sessionId
            ? {
                ...prev,
                status: 'CAPTURED',
                utr: data.submittedUtr || prev.utr,
                webhookStatus: 'DELIVERED',
                updatedAt: data.verifiedAt || new Date().toISOString(),
              }
            : prev
        );
        setReceiptMeta({
          receiptId: data.receiptId || `RCPT-${sessionId.slice(3, 11).toUpperCase()}`,
          confirmationId: data.confirmationId || `CNF_${sessionId.slice(3, 13).toUpperCase()}`,
          confirmationProof: data.confirmationProof || '',
          verifiedBy: data.verifiedBy || 'BANK_ALERT_MATCH',
        });
        setBankSmsNotice(
          data.verifiedBy === 'BANK_ALERT_MATCH' ||
            data.verifiedBy === 'BANK_ALERT_ORDER_MATCH' ||
            data.verifiedBy === 'BANK_ALERT_AMOUNT_MATCH'
            ? 'Confirmed automatically via matching Bank Credit Alert!'
            : data.verifiedBy === 'SANDBOX_AUTO_CAPTURE'
              ? 'Confirmed automatically in Sandbox Auto-Capture mode.'
              : 'Confirmed by merchant bank verification.'
        );
        onServerSessionsChanged?.();
      } else if (data.status === 'REJECTED') {
        setCompletedTx((prev) =>
          prev && prev.id === sessionId
            ? { ...prev, status: 'FAILED', updatedAt: new Date().toISOString() }
            : prev
        );
        onServerSessionsChanged?.();
      }
    };

    let eventSource: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        eventSource = new window.EventSource(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/events`
        );
        eventSource.addEventListener('session', (evt) => {
          try {
            handleSessionPayload(JSON.parse((evt as MessageEvent).data) as LiveServerSessionSummary);
          } catch {
            // Ignore malformed SSE frame
          }
        });
      } catch {
        eventSource = null;
      }
    }

    const id = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as LiveServerSessionSummary;
        handleSessionPayload(data);
      } catch {
        // Ignore transient poll error
      }
    }, 2500);

    return () => {
      active = false;
      eventSource?.close();
      window.clearInterval(id);
    };
  }, [completedTx?.id, completedTx?.status, onServerSessionsChanged]);

  // Auto-create a live server-verified session whenever UPI or Direct Bank Transfer is selected
  // so scanning QR from ANY device auto-detects & completes live via SSE (no manual UTR needed)
  useEffect(() => {
    const needsLiveSession =
      selectedMethod === 'UPI' ||
      (selectedMethod === 'NETBANKING' && bankMode === 'DIRECT_TRANSFER' && hasDirectBankDetails);
    if (!needsLiveSession || completedTx || !draft.amount || draft.amount <= 0) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const res = await fetch('/api/v1/public/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            orderId: draft.orderId,
            amount: Number(draft.amount),
            currency: draft.currency,
            description: draft.description,
            merchantName: config.brandName,
            upiId: config.upiVpa,
            payoutAccountName: config.payoutAccountName,
            payoutBankName: config.payoutBankName,
            payoutAccountNumber: config.payoutAccountNumber,
            payoutIfscOrSwift: config.payoutIfscOrSwift,
            customerName: draft.customerName,
            customerEmail: draft.customerEmail,
          }),
        });
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as LiveServerSessionSummary;
        if (!cancelled && data.id) {
          setLiveCheckoutSession(data);
          if (data.upiQrDataUrl) setUpiQrDataUrl(data.upiQrDataUrl);
          onServerSessionsChanged?.();
        }
      } catch {
        // Fallback to stateless QR if offline
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    selectedMethod,
    bankMode,
    hasDirectBankDetails,
    config.upiVpa,
    config.brandName,
    config.payoutAccountName,
    config.payoutBankName,
    config.payoutAccountNumber,
    config.payoutIfscOrSwift,
    draft.amount,
    draft.orderId,
    draft.currency,
    draft.description,
    completedTx,
  ]);

  // Real-time cross-device SSE + polling listener while OPEN on UPI / Direct Bank Transfer
  useEffect(() => {
    if (!liveCheckoutSession?.id || completedTx) return;
    const sessionId = liveCheckoutSession.id;
    let active = true;

    const handleLiveAutoDetect = (data: Partial<LiveServerSessionSummary>) => {
      if (!active || (data.id && data.id !== sessionId)) return;
      if (data.status === 'CONFIRMED') {
        const now = data.verifiedAt || new Date().toISOString();
        const isDirectBank = selectedMethod === 'NETBANKING';
        const txRecord: TransactionRecord = {
          id: sessionId,
          ownerId: config.ownerId,
          orderId: data.orderId || draft.orderId,
          amount: Number(data.amount || draft.amount),
          currency: (data.currency || draft.currency) as Currency,
          method: isDirectBank ? 'NETBANKING' : 'UPI',
          status: 'CAPTURED',
          customerName: data.customerName || draft.customerName || 'Customer',
          customerEmail: data.customerEmail || draft.customerEmail || 'direct-checkout@customer',
          instrumentSummary: isDirectBank
            ? `Direct Bank Transfer · ${config.payoutBankName || 'Merchant Bank'}`
            : `UPI QR · ${config.upiVpa}`,
          tokenId: sessionId,
          utr: data.submittedUtr || 'Auto-Verified',
          riskScore: liveRiskPreview.score,
          riskDecision: 'ALLOW',
          riskReasons: ['Auto-detected live across devices via incoming bank / UPI confirmation'],
          deviceFingerprint: currentFingerprint,
          threeDsStatus: 'NOT_REQUIRED',
          webhookStatus: 'DELIVERED',
          createdAt: data.createdAt || now,
          updatedAt: now,
        };
        setReceiptMeta({
          receiptId: data.receiptId || `RCPT-${sessionId.slice(3, 11).toUpperCase()}`,
          confirmationId: data.confirmationId || `CNF_${sessionId.slice(3, 13).toUpperCase()}`,
          confirmationProof: data.confirmationProof || '',
          verifiedBy: data.verifiedBy || 'BANK_ALERT_AMOUNT_MATCH',
        });
        setBankSmsNotice('Payment automatically detected and verified!');
        setCompletedTx(txRecord);
        onServerSessionsChanged?.();
      }
    };

    let eventSource: EventSource | null = null;
    if (typeof window !== 'undefined' && typeof window.EventSource === 'function') {
      try {
        eventSource = new window.EventSource(
          `/api/v1/sessions/${encodeURIComponent(sessionId)}/events`
        );
        eventSource.addEventListener('session', (evt) => {
          try {
            handleLiveAutoDetect(JSON.parse((evt as MessageEvent).data) as LiveServerSessionSummary);
          } catch {
            // Ignore malformed SSE frame
          }
        });
      } catch {
        eventSource = null;
      }
    }

    const pollId = window.setInterval(async () => {
      try {
        const res = await fetch(`/api/v1/sessions/${encodeURIComponent(sessionId)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as LiveServerSessionSummary;
        handleLiveAutoDetect(data);
      } catch {
        // Ignore transient poll errors
      }
    }, 2500);

    return () => {
      active = false;
      eventSource?.close();
      window.clearInterval(pollId);
    };
  }, [liveCheckoutSession?.id, completedTx]);

  const cardDigits = sanitizeDigits(cardNumber);
  const detectedNetwork = detectCardNetwork(cardDigits);
  const cardBin = extractBin(cardDigits);
  const binInfo = cardBin.length >= 6 ? lookupBinIssuer(cardBin) : null;
  const isLuhnValid = cardDigits.length >= 13 && luhnCheck(cardDigits);

  const liveRiskPreview = useMemo(() => {
    return evaluateRisk({
      amount: Number(draft.amount) || 0,
      method: selectedMethod,
      deviceFingerprint: currentFingerprint,
      bannedFingerprints,
      recentAttemptsFromDevice,
      velocityLimitPerMin: config.velocityLimitPerMin,
      maxTransactionAmount: config.maxTransactionAmount,
      threeDsThreshold: config.threeDsThreshold,
      codMaxAmount: config.codMaxAmount,
      cardBin: selectedMethod === 'CARD' ? cardBin : undefined,
      blockedBins: config.blockedBins,
      customerEmail: draft.customerEmail || 'customer@example.com',
    });
  }, [
    draft.amount,
    draft.customerEmail,
    selectedMethod,
    currentFingerprint,
    bannedFingerprints,
    recentAttemptsFromDevice,
    config,
    cardBin,
  ]);

  function copyWithFeedback(key: string, value: string) {
    if (!value) return;
    void navigator.clipboard.writeText(value);
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
  }

  function resetSession(overrides?: Partial<CheckoutSessionDraft>, method?: PaymentMethod) {
    setDraft((prev) => ({
      ...prev,
      orderId: generateOrderId('ORD'),
      ...overrides,
    }));
    if (method && availableMethods.includes(method)) {
      setSelectedMethod(method);
    }
    setSessionSecondsLeft(480);
    setPending3ds(null);
    setCompletedTx(null);
    setLiveCheckoutSession(null);
    setReceiptMeta(null);
    setFormError('');
    setOtpError('');
    setOtpInput('');
    setUpiUtr('');
    setBankTransferUtr('');
    setBankSmsNotice('');
  }

  function formatTimer(totalSec: number): string {
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function parseExpiry(raw: string): { month: number; year: number } {
    const cleaned = raw.replace(/\s/g, '');
    const parts = cleaned.split('/');
    if (parts.length !== 2) return { month: 0, year: 0 };
    return { month: Number(parts[0]), year: Number(parts[1]) };
  }

  function resolveCustomerDetails(): { name: string; email: string } | null {
    const name = draft.customerName.trim();
    const email = draft.customerEmail.trim();
    if (standaloneMode) {
      if (!name) {
        setFormError('Please enter your name for the payment receipt.');
        return null;
      }
      if (!email.includes('@')) {
        setFormError('Please enter a valid email address for the receipt.');
        return null;
      }
      return { name, email };
    }
    if (!name || !email.includes('@')) {
      setFormError('Enter a valid customer name and email in the session builder.');
      return null;
    }
    return { name, email };
  }

  async function handleCardSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');

    const customer = resolveCustomerDetails();
    if (!customer) return;
    if (!draft.amount || draft.amount <= 0) {
      setFormError('Payment amount must be greater than zero.');
      return;
    }
    if (!luhnCheck(cardNumber)) {
      setFormError('Card number failed Luhn checksum validation.');
      return;
    }
    const { month, year } = parseExpiry(cardExpiry);
    if (!validateExpiry(month, year)) {
      setFormError('Card expiry date is invalid or expired (use MM/YY).');
      return;
    }
    if (!validateCvc(cardCvc, detectedNetwork)) {
      setFormError('Enter a valid 3-digit (or 4-digit Amex) security code.');
      return;
    }

    setSubmitting(true);
    try {
      const risk = liveRiskPreview;
      const now = new Date().toISOString();
      const txId = `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

      if (risk.decision === 'BLOCK') {
        const blockedTx: TransactionRecord = {
          id: txId,
          ownerId: config.ownerId,
          orderId: draft.orderId,
          amount: Number(draft.amount),
          currency: draft.currency,
          method: 'CARD',
          status: 'BLOCKED',
          customerName: customer.name,
          customerEmail: customer.email,
          instrumentSummary: `${detectedNetwork} •••• ${cardDigits.slice(-4)} (Blocked)`,
          tokenId: '',
          utr: '',
          riskScore: risk.score,
          riskDecision: 'BLOCK',
          riskReasons: risk.reasons,
          deviceFingerprint: currentFingerprint,
          threeDsStatus: 'FAILED',
          webhookStatus: 'DELIVERED',
          createdAt: now,
          updatedAt: now,
        };
        await onRecordTransaction(blockedTx);
        setCompletedTx(blockedTx);
        return;
      }

      const require3ds = risk.decision === 'CHALLENGE_3DS';
      const tokenizePayload = JSON.stringify({
        cardNumber: cardDigits,
        expMonth: month,
        expYear: year,
        cvc: cardCvc,
        require3ds,
        orderId: draft.orderId,
        ...(standaloneMode ? {} : { sandboxMode: true }),
      });
      const tokenRes = standaloneMode
        ? await fetch('/api/gateway/tokenize-card', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: tokenizePayload,
          })
        : await merchantApiFetch('/api/gateway/tokenize-card', {
            method: 'POST',
            body: tokenizePayload,
          });

      const tokenJson = (await tokenRes.json()) as {
        error?: string;
        token?: {
          tokenId: string;
          maskedPan: string;
          instrumentSummary: string;
        };
        authCode?: string;
        threeDsChallenge?: {
          challengeId: string;
          demoOtpHint?: string;
        } | null;
      };

      if (!tokenRes.ok || !tokenJson.token) {
        setFormError(tokenJson.error || 'Card tokenization failed.');
        return;
      }

      const txRecord: TransactionRecord = {
        id: txId,
        ownerId: config.ownerId,
        orderId: draft.orderId,
        amount: Number(draft.amount),
        currency: draft.currency,
        method: 'CARD',
        status: require3ds ? 'PENDING_3DS' : 'CAPTURED',
        customerName: customer.name,
        customerEmail: customer.email,
        instrumentSummary: tokenJson.token.instrumentSummary,
        tokenId: tokenJson.token.tokenId,
        utr: tokenJson.authCode || '',
        riskScore: risk.score,
        riskDecision: risk.decision,
        riskReasons: risk.reasons,
        deviceFingerprint: currentFingerprint,
        threeDsStatus: require3ds ? 'CHALLENGED' : 'NOT_REQUIRED',
        webhookStatus: require3ds ? 'PENDING' : 'DELIVERED',
        createdAt: now,
        updatedAt: now,
      };

      await onRecordTransaction(txRecord);

      if (require3ds && tokenJson.threeDsChallenge) {
        setPending3ds({
          txId,
          challengeId: tokenJson.threeDsChallenge.challengeId,
          orderId: draft.orderId,
          maskedCard: tokenJson.token.maskedPan,
          tokenId: tokenJson.token.tokenId,
          instrumentSummary: tokenJson.token.instrumentSummary,
          demoOtpHint: tokenJson.threeDsChallenge.demoOtpHint,
        });
      } else {
        setCompletedTx(txRecord);
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handle3dsVerify(e: React.FormEvent) {
    e.preventDefault();
    if (!pending3ds) return;
    setOtpError('');
    setSubmitting(true);
    try {
      const res = await fetch('/api/gateway/verify-3ds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          challengeId: pending3ds.challengeId,
          otp: otpInput.trim(),
        }),
      });
      const json = (await res.json()) as { verified?: boolean; authCode?: string; error?: string };
      if (!res.ok || !json.verified || !json.authCode) {
        setOtpError(json.error || 'OTP verification failed.');
        return;
      }

      await onComplete3dsTransaction(pending3ds.txId, json.authCode, true);
      const now = new Date().toISOString();
      setCompletedTx({
        id: pending3ds.txId,
        ownerId: config.ownerId,
        orderId: pending3ds.orderId,
        amount: Number(draft.amount),
        currency: draft.currency,
        method: 'CARD',
        status: 'CAPTURED',
        customerName: draft.customerName.trim() || 'Customer',
        customerEmail: draft.customerEmail.trim() || 'customer@example.com',
        instrumentSummary: pending3ds.instrumentSummary,
        tokenId: pending3ds.tokenId,
        utr: json.authCode,
        riskScore: liveRiskPreview.score,
        riskDecision: 'CHALLENGE_3DS',
        riskReasons: liveRiskPreview.reasons,
        deviceFingerprint: currentFingerprint,
        threeDsStatus: 'AUTHENTICATED',
        webhookStatus: 'DELIVERED',
        createdAt: now,
        updatedAt: now,
      });
      setPending3ds(null);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAlternateMethodSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');

    const customer = resolveCustomerDetails();
    if (!customer) return;
    if (!draft.amount || draft.amount <= 0) {
      setFormError('Payment amount must be greater than zero.');
      return;
    }

    const isDirectBank = selectedMethod === 'NETBANKING' && bankMode === 'DIRECT_TRANSFER';

    const rawOptionalUtr = (selectedMethod === 'UPI' ? upiUtr : isDirectBank ? bankTransferUtr : '').trim();
    let normalizedOptionalUtr = '';
    if (rawOptionalUtr) {
      normalizedOptionalUtr = extractUtrFromText(rawOptionalUtr);
      if (!validateUtr(normalizedOptionalUtr)) {
        setFormError(
          'Optional Bank UTR must be 12 to 22 alphanumeric characters (or leave blank to auto-verify without UTR).'
        );
        return;
      }
    }

    setSubmitting(true);
    setBankSmsNotice('');
    try {
      const risk = liveRiskPreview;
      const now = new Date().toISOString();
      let txId = `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

      const isBlocked = risk.decision === 'BLOCK';
      let requiresManualBankCheck =
        !isBlocked &&
        config.upiVerificationMode === 'MANUAL_REVIEW' &&
        (selectedMethod === 'UPI' || isDirectBank);

      let instrumentSummary = '';
      let utr = '';
      let tokenId = '';
      let serverAutoConfirmed = false;

      // Register real UPI / Direct Bank Transfer via live server session (works with OR without manual UTR)
      if (!isBlocked && (selectedMethod === 'UPI' || isDirectBank)) {
        let activeSessionId = liveCheckoutSession?.id || '';
        if (!activeSessionId) {
          const createRes = await fetch('/api/v1/public/checkout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              orderId: draft.orderId,
              amount: Number(draft.amount),
              currency: draft.currency,
              description: draft.description,
              merchantName: config.brandName,
              upiId: config.upiVpa,
              payoutAccountName: config.payoutAccountName,
              payoutBankName: config.payoutBankName,
              payoutAccountNumber: config.payoutAccountNumber,
              payoutIfscOrSwift: config.payoutIfscOrSwift,
              customerName: customer.name,
              customerEmail: customer.email,
            }),
          });
          const createdSession = (await createRes.json()) as { id?: string; error?: string };
          if (!createRes.ok || !createdSession.id) {
            setFormError(createdSession.error || 'Could not initialize server verification session.');
            return;
          }
          activeSessionId = createdSession.id;
        }

        const claimRes = await fetch(
          `/api/v1/sessions/${encodeURIComponent(activeSessionId)}/claim-payment`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              utr: normalizedOptionalUtr || undefined,
              rail: isDirectBank ? 'BANK_TRANSFER' : 'UPI',
              payerVpa: upiPayerVpa.trim(),
              customerName: customer.name,
              customerEmail: customer.email,
            }),
          }
        );
        const claimData = (await claimRes.json()) as Partial<LiveServerSessionSummary> & {
          autoConfirmed?: boolean;
          error?: string;
        };
        if (!claimRes.ok) {
          setFormError(claimData.error || 'Could not verify payment status.');
          return;
        }

        txId = activeSessionId;
        utr = claimData.submittedUtr || normalizedOptionalUtr;
        serverAutoConfirmed = Boolean(claimData.autoConfirmed || claimData.status === 'CONFIRMED');
        if (serverAutoConfirmed) {
          requiresManualBankCheck = false;
          setReceiptMeta({
            receiptId: claimData.receiptId || `RCPT-${activeSessionId.slice(3, 11).toUpperCase()}`,
            confirmationId:
              claimData.confirmationId || `CNF_${activeSessionId.slice(3, 13).toUpperCase()}`,
            confirmationProof: claimData.confirmationProof || '',
            verifiedBy: claimData.verifiedBy || 'BANK_ALERT_MATCH',
          });
          setBankSmsNotice(
            claimData.verifiedBy === 'SANDBOX_AUTO_CAPTURE'
              ? 'Payment automatically captured and confirmed!'
              : 'Automatically matched against an existing incoming Bank / UPI Credit Alert!'
          );
        } else if (config.upiVerificationMode === 'AUTO_CAPTURE' && !standaloneMode) {
          const confirmRes = await merchantApiFetch(
            `/api/v1/sessions/${encodeURIComponent(activeSessionId)}/confirm`,
            {
              method: 'POST',
              body: JSON.stringify({ utr: normalizedOptionalUtr || undefined }),
            }
          );
          const confirmData = (await confirmRes.json()) as {
            session?: LiveServerSessionSummary;
          };
          if (confirmData.session) {
            requiresManualBankCheck = false;
            utr = confirmData.session.submittedUtr || utr;
            setReceiptMeta({
              receiptId:
                confirmData.session.receiptId ||
                `RCPT-${activeSessionId.slice(3, 11).toUpperCase()}`,
              confirmationId:
                confirmData.session.confirmationId ||
                `CNF_${activeSessionId.slice(3, 13).toUpperCase()}`,
              confirmationProof: confirmData.session.confirmationProof || '',
              verifiedBy: confirmData.session.verifiedBy || 'MERCHANT_MANUAL',
            });
          }
        }
        onServerSessionsChanged?.();
      }

      if (selectedMethod === 'UPI') {
        instrumentSummary = `UPI QR · ${upiPayerVpa.trim() || config.upiVpa}`;
        utr = isBlocked ? '' : utr;
        tokenId = isBlocked ? '' : txId;
      } else if (selectedMethod === 'NETBANKING') {
        if (isDirectBank) {
          instrumentSummary = `Direct Bank Transfer · ${config.payoutBankName || 'Merchant Bank'}`;
          utr = isBlocked ? '' : utr;
          tokenId = isBlocked ? '' : txId;
        } else {
          instrumentSummary = `${selectedBank} NetBanking`;
          utr = isBlocked ? '' : `NB${Date.now().toString().slice(-10)}`;
          tokenId = isBlocked ? '' : `tok_nb_${Math.random().toString(36).slice(2, 10)}`;
        }
      } else if (selectedMethod === 'WALLET') {
        instrumentSummary = selectedWallet;
        utr = isBlocked ? '' : `WLT${Date.now().toString().slice(-9)}`;
        tokenId = isBlocked ? '' : `tok_wlt_${Math.random().toString(36).slice(2, 10)}`;
      } else {
        instrumentSummary = 'Cash on Delivery · COD_ORDER_PLACED';
        utr = isBlocked ? '' : `COD${draft.orderId.slice(-6)}`;
        tokenId = isBlocked ? '' : `tok_cod_${Math.random().toString(36).slice(2, 10)}`;
      }

      const finalStatus = isBlocked
        ? 'BLOCKED'
        : requiresManualBankCheck
          ? 'INITIATED'
          : 'CAPTURED';

      const txRecord: TransactionRecord = {
        id: txId,
        ownerId: config.ownerId,
        orderId: draft.orderId,
        amount: Number(draft.amount),
        currency: draft.currency,
        method: selectedMethod,
        status: finalStatus,
        customerName: customer.name,
        customerEmail: customer.email,
        instrumentSummary,
        tokenId,
        utr,
        riskScore: risk.score,
        riskDecision: risk.decision,
        riskReasons: serverAutoConfirmed
          ? ['Verified automatically via real-time Bank Credit Alert match']
          : risk.reasons,
        deviceFingerprint: currentFingerprint,
        threeDsStatus: 'NOT_REQUIRED',
        webhookStatus: finalStatus === 'INITIATED' ? 'PENDING' : 'DELIVERED',
        createdAt: now,
        updatedAt: now,
      };

      await onRecordTransaction(txRecord);
      setCompletedTx(txRecord);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSimulateBankSmsForReceipt() {
    if (!completedTx) return;
    setSimulatingBankSms(true);
    setBankSmsNotice('');
    try {
      const prefix =
        completedTx.currency === 'USD'
          ? 'USD '
          : completedTx.currency === 'EUR'
            ? 'EUR '
            : 'Rs. ';
      const rawText = completedTx.utr
        ? `${prefix}${completedTx.amount.toFixed(2)} credited to a/c XX2041 via UPI Ref No ${completedTx.utr}`
        : `You received ${prefix}${completedTx.amount.toFixed(2)} from ${completedTx.customerName || 'Customer'} on Google Pay for ${completedTx.orderId}`;
      const res = await merchantApiFetch('/api/v1/bank-alerts/ingest', {
        method: 'POST',
        body: JSON.stringify({ rawText }),
      });
      const data = (await res.json()) as {
        matched?: boolean;
        error?: string;
        confirmedSession?: LiveServerSessionSummary | null;
      };
      if (!res.ok) {
        setBankSmsNotice(data.error || 'Could not ingest test bank alert.');
        return;
      }
      if (data.matched) {
        const cs = data.confirmedSession;
        setCompletedTx((prev) =>
          prev
            ? {
                ...prev,
                status: 'CAPTURED',
                utr: cs?.submittedUtr || prev.utr || 'Auto-Verified',
                webhookStatus: 'DELIVERED',
                updatedAt: new Date().toISOString(),
              }
            : prev
        );
        if (cs) {
          setReceiptMeta({
            receiptId: cs.receiptId || `RCPT-${cs.id.slice(3, 11).toUpperCase()}`,
            confirmationId: cs.confirmationId || `CNF_${cs.id.slice(3, 13).toUpperCase()}`,
            confirmationProof: cs.confirmationProof || '',
            verifiedBy: cs.verifiedBy || 'BANK_ALERT_AMOUNT_MATCH',
          });
        }
        setBankSmsNotice('Bank / UPI credit alert matched — payment auto-confirmed!');
        onServerSessionsChanged?.();
      }
    } finally {
      setSimulatingBankSms(false);
    }
  }

  function renderMethodIcon(m: PaymentMethod) {
    switch (m) {
      case 'CARD':
        return <CreditCard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      case 'UPI':
        return <QrCode className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      case 'NETBANKING':
        return <Building2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      case 'WALLET':
        return <Wallet className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      case 'COD':
        return <Truck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    }
  }

  const checkoutCard = (
    <section
      aria-label="Live hosted checkout portal"
      className={`${
        standaloneMode ? 'w-full max-w-xl mx-auto' : 'lg:col-span-7'
      } bg-white border border-slate-200 rounded-xl overflow-hidden`}
    >
      {/* White-Label Merchant Banner */}
      <div
        className="px-6 py-5 text-white flex flex-wrap items-center justify-between gap-4"
        style={{ backgroundColor: config.accentColor }}
      >
        <div>
          <p className="text-xs text-white/80 font-medium">{config.brandName}</p>
          <p className="text-2xl font-semibold font-mono tabular-nums mt-0.5">
            {formatCurrency(draft.amount || 0, draft.currency)}
          </p>
          <p className="text-xs text-white/80 mt-0.5">{draft.description}</p>
        </div>
        <div className="text-right">
          <div className="inline-flex items-center gap-1.5 text-xs font-mono tabular-nums text-white/95">
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            Expires in {formatTimer(sessionSecondsLeft)}
          </div>
          <p className="text-xs text-white/75 font-mono mt-1">{draft.orderId}</p>
        </div>
      </div>

      <div className="p-6">
        {/* State 1: Completed, Pending Bank Verification, or Blocked Receipt */}
        {completedTx ? (
          <div className="space-y-6 py-2">
            <div className="flex items-start gap-3">
              {completedTx.status === 'BLOCKED' ? (
                <ShieldAlert className="w-6 h-6 text-red-600 shrink-0 mt-0.5" aria-hidden="true" />
              ) : completedTx.status === 'INITIATED' ? (
                <Clock className="w-6 h-6 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="w-6 h-6 text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <div>
                <h3 className="text-lg font-semibold text-slate-900">
                  {completedTx.status === 'BLOCKED'
                    ? 'Payment Blocked by Security Shield'
                    : completedTx.status === 'INITIATED'
                    ? 'Payment Submitted — Awaiting Bank Verification'
                    : 'Payment Captured & Verified'}
                </h3>
                <p className="text-sm text-slate-600 mt-1">
                  {completedTx.status === 'BLOCKED'
                    ? 'This attempt violated one or more gateway security policies and was rejected prior to settlement.'
                    : completedTx.status === 'INITIATED'
                    ? completedTx.utr
                      ? `Reference ${completedTx.utr} has been sent to ${config.brandName}. This page auto-updates the instant the bank credit alert matches or the merchant confirms.`
                      : `We notified ${config.brandName} that you paid. This page auto-completes the instant the incoming bank/UPI alert matches or the merchant confirms.`
                    : `Order ${completedTx.orderId} has been settled via ${methodLabel(completedTx.method)} and an HMAC-SHA256 webhook was recorded.`}
                </p>
              </div>
            </div>

            <dl className="divide-y divide-slate-100 border-y border-slate-200 text-sm">
              {completedTx.status === 'CAPTURED' && (
                <>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">Receipt Number</dt>
                    <dd className="font-mono text-xs font-semibold text-slate-900">
                      {receiptMeta?.receiptId || `RCPT-${completedTx.orderId.replace(/[^A-Z0-9]/gi, '').slice(-8).toUpperCase()}`}
                    </dd>
                  </div>
                  <div className="py-2.5 flex justify-between gap-4">
                    <dt className="text-slate-500">Gateway Confirmation ID</dt>
                    <dd className="font-mono text-xs font-semibold text-emerald-700">
                      {receiptMeta?.confirmationId || `CNF_${completedTx.id.replace(/[^A-Z0-9]/gi, '').slice(-10).toUpperCase()}`}
                    </dd>
                  </div>
                </>
              )}
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Order Reference</dt>
                <dd className="font-mono text-xs text-slate-900">{completedTx.orderId}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-slate-500">Instrument</dt>
                <dd className="font-mono text-xs text-slate-900">{completedTx.instrumentSummary}</dd>
              </div>
              {completedTx.tokenId && !standaloneMode && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Vault Token</dt>
                  <dd className="font-mono text-xs text-slate-900">{completedTx.tokenId}</dd>
                </div>
              )}
              {completedTx.utr && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Bank UTR / Auth Ref</dt>
                  <dd className="font-mono text-xs text-slate-900">{completedTx.utr}</dd>
                </div>
              )}
              {!standaloneMode && (
                <div className="py-2.5 flex justify-between gap-4">
                  <dt className="text-slate-500">Risk Assessment</dt>
                  <dd className="font-mono text-xs text-slate-900 tabular-nums">
                    {completedTx.riskScore}/100 ({completedTx.riskDecision})
                  </dd>
                </div>
              )}
            </dl>

            {completedTx.status === 'BLOCKED' && !standaloneMode && (
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-red-700">Triggered Security Rules:</p>
                <ul className="list-disc pl-5 text-xs text-slate-700 space-y-1">
                  {completedTx.riskReasons.map((reason, idx) => (
                    <li key={idx}>{reason}</li>
                  ))}
                </ul>
              </div>
            )}

            {bankSmsNotice && (
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-medium text-emerald-800">
                {bankSmsNotice}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 print:hidden">
              {completedTx.status === 'CAPTURED' && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      downloadPaymentReceipt({
                        receiptId:
                          receiptMeta?.receiptId ||
                          `RCPT-${completedTx.orderId.replace(/[^A-Z0-9]/gi, '').slice(-8).toUpperCase()}`,
                        confirmationId:
                          receiptMeta?.confirmationId ||
                          `CNF_${completedTx.id.replace(/[^A-Z0-9]/gi, '').slice(-10).toUpperCase()}`,
                        orderId: completedTx.orderId,
                        sessionId: completedTx.id,
                        amount: completedTx.amount,
                        currency: completedTx.currency,
                        description: draft.description,
                        merchantName: config.brandName,
                        merchantVpa: config.upiVpa,
                        merchantSupportEmail: config.supportEmail,
                        customerName: completedTx.customerName,
                        customerEmail: completedTx.customerEmail,
                        methodLabel: methodLabel(completedTx.method),
                        utr: completedTx.utr || 'Confirmed',
                        verificationSource:
                          receiptMeta?.verifiedBy === 'BANK_ALERT_MATCH' ||
                          receiptMeta?.verifiedBy === 'BANK_ALERT_ORDER_MATCH' ||
                          receiptMeta?.verifiedBy === 'BANK_ALERT_AMOUNT_MATCH'
                            ? 'Automatic Bank Credit Alert Match'
                            : 'Gateway Confirmed',
                        confirmedAt: completedTx.updatedAt,
                        confirmationProof: receiptMeta?.confirmationProof,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
                  >
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    Download Receipt
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                  >
                    <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                    Print Receipt
                  </button>
                </>
              )}
              {completedTx.status === 'INITIATED' && !standaloneMode && completedTx.id.startsWith('cs_') && (
                <button
                  type="button"
                  disabled={simulatingBankSms}
                  onClick={() => void handleSimulateBankSmsForReceipt()}
                  className="px-4 py-2 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 transition-colors"
                >
                  {simulatingBankSms ? 'Matching Bank SMS...' : 'Simulate Matching Bank SMS'}
                </button>
              )}
              <button
                type="button"
                onClick={() => resetSession()}
                className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
              >
                {standaloneMode ? 'Make Another Payment' : 'Start New Payment'}
              </button>
              {!standaloneMode && (
                <button
                  type="button"
                  onClick={() => onInspectTransaction(completedTx)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  Inspect in Ledger
                </button>
              )}
              {standaloneMode && onExitStandalone && (
                <button
                  type="button"
                  onClick={onExitStandalone}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
                >
                  Return to Merchant Console
                </button>
              )}
            </div>
          </div>
        ) : pending3ds ? (
          /* State 2: 3-D Secure 2.0 OTP Challenge */
          <form onSubmit={handle3dsVerify} className="space-y-5 py-2">
            <div className="flex items-start gap-3 pb-4 border-b border-slate-200">
              <ShieldCheck className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  3-D Secure 2.0 Authentication Required
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Verify card <span className="font-mono font-medium">{pending3ds.maskedCard}</span> for{' '}
                  <span className="font-mono font-medium">
                    {formatCurrency(draft.amount, draft.currency)}
                  </span>
                  . Enter the 6-digit issuer OTP below
                  {!standaloneMode && pending3ds.demoOtpHint ? (
                    <>
                      {' '}(Sandbox OTP:{' '}
                      <span className="font-mono font-semibold text-slate-900">
                        {pending3ds.demoOtpHint}
                      </span>
                      )
                    </>
                  ) : null}
                  .
                </p>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="threeds-otp-input" className="text-xs font-medium text-slate-700">
                  One-Time Verification Code (6 digits)
                </label>
                {!standaloneMode && pending3ds.demoOtpHint && (
                  <button
                    type="button"
                    onClick={() => setOtpInput(pending3ds.demoOtpHint || '')}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    Fill Test OTP ({pending3ds.demoOtpHint})
                  </button>
                )}
              </div>
              <input
                id="threeds-otp-input"
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={otpInput}
                onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, ''))}
                placeholder="Enter 6-digit OTP"
                className="w-full h-11 px-4 text-base font-mono tracking-widest border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                autoFocus
              />
            </div>

            {otpError && (
              <p role="alert" className="text-xs font-medium text-red-700">
                {otpError}
              </p>
            )}

            <div className="flex items-center gap-3">
              <button
                type="submit"
                disabled={submitting || otpInput.length < 6}
                className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50"
                style={{ backgroundColor: config.accentColor }}
              >
                {submitting ? 'Verifying...' : 'Verify & Complete Payment'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void onComplete3dsTransaction(pending3ds.txId, '', false);
                  setPending3ds(null);
                  setFormError('3-D Secure authentication cancelled by customer.');
                }}
                className="px-4 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancel Challenge
              </button>
            </div>
          </form>
        ) : (
          /* State 3: Active Multi-Method Payment Form */
          <div className="space-y-6">
            {/* Customer Contact Fields (only shown inline in Standalone Customer Checkout mode) */}
            {standaloneMode && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-slate-100">
                <div>
                  <label htmlFor="standalone-customer-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Your Name
                  </label>
                  <input
                    id="standalone-customer-name"
                    type="text"
                    required
                    value={draft.customerName}
                    onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value }))}
                    placeholder="Full name"
                    className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="standalone-customer-email" className="block text-xs font-medium text-slate-700 mb-1">
                    Email for Receipt
                  </label>
                  <input
                    id="standalone-customer-email"
                    type="email"
                    required
                    value={draft.customerEmail}
                    onChange={(e) => setDraft((d) => ({ ...d, customerEmail: e.target.value }))}
                    placeholder="you@example.com"
                    className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              </div>
            )}

            {/* Payment Rail Selector */}
            <div
              role="tablist"
              aria-label="Choose payment method"
              className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-100 rounded-lg"
            >
              {availableMethods.map((method) => (
                <button
                  key={method}
                  type="button"
                  role="tab"
                  aria-selected={selectedMethod === method}
                  onClick={() => {
                    setSelectedMethod(method);
                    setFormError('');
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    selectedMethod === method
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {renderMethodIcon(method)}
                  {method === 'NETBANKING' ? 'Bank Transfer' : methodLabel(method)}
                </button>
              ))}
            </div>

            {formError && (
              <div
                role="alert"
                className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs font-medium text-red-700"
              >
                {formError}
              </div>
            )}

            {/* CARD PAYMENT FORM */}
            {selectedMethod === 'CARD' && (
              <form onSubmit={handleCardSubmit} className="space-y-4">
                {config.cardAcquirer === 'SANDBOX' && (
                  <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
                    Card checkout runs in Sandbox vault mode (no real card settlement). Use{' '}
                    <span className="font-medium text-slate-900">UPI QR</span> or{' '}
                    <span className="font-medium text-slate-900">Bank Transfer</span> for live direct payouts, or connect a card acquirer in Receive Money.
                  </p>
                )}

                {!standaloneMode && (
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span>Quick test cards:</span>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setCardNumber('4242 4242 4242 4242')}
                        className="font-mono text-blue-700 hover:underline"
                      >
                        Visa 4242
                      </button>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setCardNumber('6521 1234 5678 9012')}
                        className="font-mono text-blue-700 hover:underline"
                      >
                        RuPay 6521
                      </button>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => setCardNumber('4000 0012 3456 7899')}
                        className="font-mono text-red-700 hover:underline"
                      >
                        Blocked BIN 4000
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <label htmlFor="card-holder-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Cardholder Name
                  </label>
                  <input
                    id="card-holder-input"
                    type="text"
                    required
                    value={cardHolder}
                    onChange={(e) => setCardHolder(e.target.value)}
                    placeholder="Name on card"
                    className="w-full h-10 px-3 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label htmlFor="card-number-input" className="text-xs font-medium text-slate-700">
                      Card Number
                    </label>
                    <span className="text-xs font-mono text-slate-500">
                      {detectedNetwork !== 'UNKNOWN' ? detectedNetwork : 'Luhn verified'}
                      {binInfo ? ` · ${binInfo.bank}` : ''}
                      {cardDigits.length >= 13
                        ? isLuhnValid
                          ? ' · Valid'
                          : ' · Invalid checksum'
                        : ''}
                    </span>
                  </div>
                  <input
                    id="card-number-input"
                    type="text"
                    inputMode="numeric"
                    autoComplete="cc-number"
                    required
                    value={cardNumber}
                    onChange={(e) => setCardNumber(formatCardDisplay(e.target.value))}
                    placeholder="4242 4242 4242 4242"
                    className="w-full h-10 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="card-expiry-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Expiry (MM/YY)
                    </label>
                    <input
                      id="card-expiry-input"
                      type="text"
                      required
                      maxLength={5}
                      value={cardExpiry}
                      onChange={(e) => {
                        const d = e.target.value.replace(/\D/g, '').slice(0, 4);
                        setCardExpiry(d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d);
                      }}
                      placeholder="12/29"
                      className="w-full h-10 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>

                  <div>
                    <label htmlFor="card-cvc-input" className="block text-xs font-medium text-slate-700 mb-1.5">
                      CVC / CVV
                    </label>
                    <input
                      id="card-cvc-input"
                      type="password"
                      inputMode="numeric"
                      required
                      maxLength={4}
                      value={cardCvc}
                      onChange={(e) => setCardCvc(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="842"
                      className="w-full h-10 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>

                <div className="pt-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <p className="inline-flex items-center gap-1.5 text-xs text-slate-500">
                    <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    Tokenized server-side; raw PAN and CVV are never stored.
                  </p>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap shrink-0"
                    style={{ backgroundColor: config.accentColor }}
                  >
                    {submitting
                      ? 'Authorizing...'
                      : `Pay ${formatCurrency(draft.amount || 0, draft.currency)}`}
                  </button>
                </div>
              </form>
            )}

            {/* DYNAMIC UPI QR + UTR FORM (Direct to Merchant Bank) */}
            {selectedMethod === 'UPI' && (
              <form onSubmit={handleAlternateMethodSubmit} className="space-y-5">
                <div className="flex flex-col sm:flex-row gap-6 items-start">
                  <div className="w-48 h-48 shrink-0 border border-slate-200 rounded-xl bg-white p-2 flex items-center justify-center">
                    {upiQrDataUrl ? (
                      <img
                        src={upiQrDataUrl}
                        alt={`Scannable UPI QR Code for ${draft.orderId}`}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-slate-400">Generating QR...</span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-3">
                    <div>
                      <p className="text-xs font-medium text-slate-500">Pay Direct to Merchant UPI ID</p>
                      <div className="mt-1 flex items-center gap-2">
                        <span className="text-sm font-mono font-semibold text-slate-900 break-all">
                          {config.upiVpa}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyWithFeedback('vpa', config.upiVpa)}
                          aria-label="Copy merchant UPI ID"
                          className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 shrink-0"
                        >
                          {copiedKey === 'vpa' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <UpiAppLauncherPanel
                      vpa={config.upiVpa}
                      merchantName={config.brandName}
                      amount={Number(draft.amount) || 1}
                      currency={draft.currency}
                      orderId={draft.orderId}
                      qrDataUrl={upiQrDataUrl}
                      embedded={false}
                      sessionId={liveCheckoutSession?.id || ''}
                      copiedKey={copiedKey}
                      onCopy={copyWithFeedback}
                    />

                    <div>
                      <label htmlFor="upi-payer-vpa" className="block text-xs font-medium text-slate-700 mb-1">
                        Your UPI ID (Optional)
                      </label>
                      <input
                        id="upi-payer-vpa"
                        type="text"
                        value={upiPayerVpa}
                        onChange={(e) => setUpiPayerVpa(e.target.value)}
                        placeholder="yourname@okaxis"
                        className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      Live Auto-Detection Active {liveCheckoutSession ? `(${liveCheckoutSession.id})` : ''}
                    </span>
                    <span className="text-[11px] font-medium text-emerald-700">
                      {config.upiVerificationMode === 'AUTO_CAPTURE'
                        ? 'Auto-capture enabled · No UTR required'
                        : 'Auto-completes on bank/UPI alert'}
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap"
                    style={{ backgroundColor: config.accentColor }}
                  >
                    {submitting
                      ? 'Verifying Payment...'
                      : config.upiVerificationMode === 'AUTO_CAPTURE'
                        ? "I've Paid — Auto-Capture & Confirm"
                        : "I've Paid — Auto-Verify Payment"}
                  </button>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="upi-utr-input" className="text-[11px] font-medium text-slate-600">
                        Optional: 12-Digit UPI UTR / Paste Bank SMS (not required)
                      </label>
                      {!standaloneMode && (
                        <button
                          type="button"
                          onClick={() =>
                            setUpiUtr(`4342${Math.floor(10000000 + Math.random() * 89999999)}`)
                          }
                          className="text-[11px] font-medium text-blue-700 hover:underline"
                        >
                          Fill Sample UTR
                        </button>
                      )}
                    </div>
                    <input
                      id="upi-utr-input"
                      type="text"
                      value={upiUtr}
                      onChange={(e) => {
                        const val = e.target.value;
                        setUpiUtr(val.length > 26 ? extractUtrFromText(val) : val);
                      }}
                      placeholder="Leave blank to auto-detect, or paste UTR / SMS"
                      className="w-full h-9 px-3 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                </div>
              </form>
            )}

            {/* DIRECT BANK TRANSFER & NETBANKING FORM */}
            {selectedMethod === 'NETBANKING' && (
              <form onSubmit={handleAlternateMethodSubmit} className="space-y-4">
                {hasDirectBankDetails && (
                  <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setBankMode('DIRECT_TRANSFER')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        bankMode === 'DIRECT_TRANSFER'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      Direct Bank Transfer (IMPS / NEFT)
                    </button>
                    <button
                      type="button"
                      onClick={() => setBankMode('NETBANKING')}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        bankMode === 'NETBANKING'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      NetBanking Portal
                    </button>
                  </div>
                )}

                {bankMode === 'DIRECT_TRANSFER' && hasDirectBankDetails ? (
                  <div className="space-y-4">
                    <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5 text-xs">
                      <p className="font-semibold text-slate-900">
                        Transfer {formatCurrency(draft.amount || 0, draft.currency)} directly to this bank account:
                      </p>
                      <dl className="divide-y divide-slate-200/80">
                        <div className="py-2 flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Account Holder</dt>
                          <dd className="font-medium text-slate-900 text-right">
                            {config.payoutAccountName || config.brandName}
                          </dd>
                        </div>
                        <div className="py-2 flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Bank Name</dt>
                          <dd className="font-medium text-slate-900 text-right">
                            {config.payoutBankName}
                          </dd>
                        </div>
                        <div className="py-2 flex items-center justify-between gap-3">
                          <dt className="text-slate-500">Account Number / IBAN</dt>
                          <dd className="flex items-center gap-2 font-mono font-semibold text-slate-900 tabular-nums">
                            <span>{config.payoutAccountNumber}</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('acct', config.payoutAccountNumber)}
                              aria-label="Copy account number"
                              className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100"
                            >
                              {copiedKey === 'acct' ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </dd>
                        </div>
                        <div className="py-2 flex items-center justify-between gap-3">
                          <dt className="text-slate-500">IFSC / Routing / SWIFT</dt>
                          <dd className="flex items-center gap-2 font-mono font-semibold text-slate-900">
                            <span>{config.payoutIfscOrSwift}</span>
                            <button
                              type="button"
                              onClick={() => copyWithFeedback('ifsc', config.payoutIfscOrSwift)}
                              aria-label="Copy IFSC or SWIFT code"
                              className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100"
                            >
                              {copiedKey === 'ifsc' ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </dd>
                        </div>
                      </dl>
                    </div>

                    <div className="space-y-3">
                      <button
                        type="submit"
                        disabled={submitting}
                        className="w-full px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap"
                        style={{ backgroundColor: config.accentColor }}
                      >
                        {submitting
                          ? 'Verifying Transfer...'
                          : config.upiVerificationMode === 'AUTO_CAPTURE'
                            ? "I've Transferred — Auto-Capture & Confirm"
                            : "I've Transferred — Auto-Verify Payment"}
                      </button>
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="bank-utr-input" className="text-[11px] font-medium text-slate-600">
                            Optional: Bank Transfer Reference / UTR (not required)
                          </label>
                          {!standaloneMode && (
                            <button
                              type="button"
                              onClick={() =>
                                setBankTransferUtr(
                                  `IMPS${Math.floor(1000000000 + Math.random() * 8999999999)}`
                                )
                              }
                              className="text-[11px] font-medium text-blue-700 hover:underline"
                            >
                              Fill Sample Ref
                            </button>
                          )}
                        </div>
                        <input
                          id="bank-utr-input"
                          type="text"
                          value={bankTransferUtr}
                          onChange={(e) => {
                            const val = e.target.value;
                            setBankTransferUtr(val.length > 26 ? extractUtrFromText(val) : val);
                          }}
                          placeholder="Leave blank to auto-detect, or paste IMPS / NEFT Ref"
                          className="w-full h-9 px-3 text-xs font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div>
                      <label htmlFor="netbanking-bank-select" className="block text-xs font-medium text-slate-700 mb-1.5">
                        Select Issuing Bank
                      </label>
                      <select
                        id="netbanking-bank-select"
                        value={selectedBank}
                        onChange={(e) => setSelectedBank(e.target.value)}
                        className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                      >
                        {NETBANKING_BANKS.map((bank) => (
                          <option key={bank} value={bank}>
                            {bank}
                          </option>
                        ))}
                      </select>
                    </div>
                    <p className="text-xs text-slate-500">
                      Authorizes via {selectedBank} NetBanking callback (requires live acquirer credentials for real settlement).
                    </p>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={submitting}
                        className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap"
                        style={{ backgroundColor: config.accentColor }}
                      >
                        {submitting ? 'Connecting...' : `Authorize via ${selectedBank}`}
                      </button>
                    </div>
                  </>
                )}
              </form>
            )}

            {/* DIGITAL WALLETS FORM */}
            {selectedMethod === 'WALLET' && (
              <form onSubmit={handleAlternateMethodSubmit} className="space-y-4">
                <fieldset className="space-y-2">
                  <legend className="text-xs font-medium text-slate-700 mb-2">
                    Choose Tokenized Wallet
                  </legend>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {WALLET_PROVIDERS.map((wallet) => (
                      <label
                        key={wallet}
                        className={`flex items-center gap-2.5 p-3 border rounded-lg cursor-pointer text-xs font-medium transition-colors ${
                          selectedWallet === wallet
                            ? 'border-blue-600 bg-blue-50/40 text-slate-900'
                            : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="radio"
                          name="wallet-provider"
                          value={wallet}
                          checked={selectedWallet === wallet}
                          onChange={() => setSelectedWallet(wallet)}
                          className="accent-blue-700"
                        />
                        <span>{wallet}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap"
                    style={{ backgroundColor: config.accentColor }}
                  >
                    {submitting ? 'Confirming...' : `Pay with ${selectedWallet}`}
                  </button>
                </div>
              </form>
            )}

            {/* CASH ON DELIVERY (COD) FORM */}
            {selectedMethod === 'COD' && (
              <form onSubmit={handleAlternateMethodSubmit} className="space-y-4">
                <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                  <p className="text-sm font-medium text-slate-900">
                    Cash on Delivery / Pay Later Verification
                  </p>
                  <p className="text-xs text-slate-600">
                    Decoupled instant confirmation with merchant COD limit protection (current cap:{' '}
                    <span className="font-mono font-medium text-slate-900">
                      {formatCurrency(config.codMaxAmount, config.currency)}
                    </span>
                    ).
                  </p>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 text-sm font-medium text-white rounded-lg transition-opacity disabled:opacity-50 whitespace-nowrap"
                    style={{ backgroundColor: config.accentColor }}
                  >
                    {submitting ? 'Confirming...' : 'Confirm COD Order'}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </section>
  );

  // Standalone white-label Customer Payment Page (no admin console chrome)
  if (standaloneMode) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900 py-8 sm:py-12 px-4 flex flex-col justify-between">
        <div className="w-full max-w-xl mx-auto space-y-6">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Lock className="w-3.5 h-3.5 text-emerald-700 shrink-0" aria-hidden="true" />
              <span>Secure Hosted Checkout · {config.brandName}</span>
            </div>
            {onExitStandalone && (
              <button
                type="button"
                onClick={onExitStandalone}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                Merchant Console
              </button>
            )}
          </div>

          {checkoutCard}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
            <span>Need help? Contact {config.supportEmail}</span>
            <span className="font-mono">Order {draft.orderId}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
            Hosted Checkout Portal
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Configure a payment session on the left and test your live white-label multi-method checkout on the right.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              resetSession({ amount: 1200, description: 'Starter Plan · Instant Card' }, 'CARD');
              setCardNumber('4242 4242 4242 4242');
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Preset: Instant Card
          </button>
          <button
            type="button"
            onClick={() => {
              resetSession({ amount: 4999, description: 'Pro Plan · 3DS Card Flow' }, 'CARD');
              setCardNumber('4242 4242 4242 4242');
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Preset: Card + 3DS
          </button>
          <button
            type="button"
            onClick={() => {
              resetSession({ amount: 1250, description: 'UPI QR Verified Checkout' }, 'UPI');
            }}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Preset: UPI QR
          </button>
          <button
            type="button"
            onClick={() => {
              resetSession({ amount: 18500, description: 'High-Risk BIN Block Test' }, 'CARD');
              setCardNumber('4000 0012 3456 7899');
            }}
            className="px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap"
          >
            Preset: Fraud Block
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Column: Session Parameters & Live Risk Telemetry */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Payment Session Builder</h2>
            <button
              type="button"
              onClick={() => resetSession()}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
              New Order ID
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="session-order-id" className="block text-xs font-medium text-slate-700 mb-1.5">
                Order Reference
              </label>
              <input
                id="session-order-id"
                type="text"
                value={draft.orderId}
                onChange={(e) => setDraft((d) => ({ ...d, orderId: e.target.value }))}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="session-currency" className="block text-xs font-medium text-slate-700 mb-1.5">
                Currency
              </label>
              <select
                id="session-currency"
                value={draft.currency}
                onChange={(e) => setDraft((d) => ({ ...d, currency: e.target.value as Currency }))}
                className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="EUR">EUR (€)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="session-amount" className="block text-xs font-medium text-slate-700 mb-1.5">
              Charge Amount
            </label>
            <input
              id="session-amount"
              type="number"
              min="1"
              max="10000000"
              step="1"
              value={draft.amount}
              onChange={(e) => setDraft((d) => ({ ...d, amount: Number(e.target.value) }))}
              className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="session-customer-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                Customer Name
              </label>
              <input
                id="session-customer-name"
                type="text"
                value={draft.customerName}
                onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value }))}
                className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="session-customer-email" className="block text-xs font-medium text-slate-700 mb-1.5">
                Customer Email
              </label>
              <input
                id="session-customer-email"
                type="email"
                value={draft.customerEmail}
                onChange={(e) => setDraft((d) => ({ ...d, customerEmail: e.target.value }))}
                className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          <div>
            <label htmlFor="session-desc" className="block text-xs font-medium text-slate-700 mb-1.5">
              Order Description
            </label>
            <input
              id="session-desc"
              type="text"
              value={draft.description}
              onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
              className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          {/* Pre-Flight Fraud Shield Assessment */}
          <div className="pt-4 border-t border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900">Real-Time Security Assessment</span>
              <span
                className={`font-mono font-semibold tabular-nums ${
                  liveRiskPreview.decision === 'BLOCK'
                    ? 'text-red-700'
                    : liveRiskPreview.decision === 'CHALLENGE_3DS'
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                Score {liveRiskPreview.score}/100 · {liveRiskPreview.decision}
              </span>
            </div>
            <p className="text-xs text-slate-500 font-mono">
              Device Fingerprint: {currentFingerprint}
            </p>
            <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
              {liveRiskPreview.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        </section>

        {/* Right Column: White-Label Hosted Checkout Portal */}
        {checkoutCard}
      </div>
    </div>
  );
}
