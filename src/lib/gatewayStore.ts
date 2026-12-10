import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import type {
  BannedDevice,
  MerchantConfig,
  TransactionRecord,
  WebhookDelivery,
} from '../types/gateway';
import { getFirebaseDb, handleFirestoreError, OperationType } from './firebase';
import { createDefaultMerchantConfig } from './seedData';

function toIsoString(value: unknown): string {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function clampString(val: string, maxLen: number): string {
  return String(val || '').trim().slice(0, maxLen);
}

export async function loadMerchantCloudState(uid: string, email?: string | null): Promise<{
  config: MerchantConfig;
  transactions: TransactionRecord[];
  bannedDevices: BannedDevice[];
  webhooks: WebhookDelivery[];
}> {
  const db = getFirebaseDb();
  // 1. Load or bootstrap merchant config
  const merchantPath = `merchants/${uid}`;
  let config: MerchantConfig;
  try {
    const snap = await getDoc(doc(db, 'merchants', uid));
    if (snap.exists()) {
      const d = snap.data();
      config = {
        ownerId: String(d.ownerId),
        brandName: String(d.brandName),
        supportEmail: String(d.supportEmail),
        accentColor: String(d.accentColor),
        currency: d.currency,
        upiVpa: String(d.upiVpa),
        upiVerificationMode:
          d.upiVerificationMode === 'AUTO_CAPTURE' ? 'AUTO_CAPTURE' : 'MANUAL_REVIEW',
        payoutAccountName: String(d.payoutAccountName ?? 'AegisPay Technologies Pvt Ltd'),
        payoutBankName: String(d.payoutBankName ?? 'HDFC Bank'),
        payoutAccountNumber: String(d.payoutAccountNumber ?? '50200084910421'),
        payoutIfscOrSwift: String(d.payoutIfscOrSwift ?? 'HDFC0001204'),
        cardAcquirer:
          d.cardAcquirer === 'STRIPE' ||
          d.cardAcquirer === 'RAZORPAY' ||
          d.cardAcquirer === 'CASHFREE'
            ? d.cardAcquirer
            : 'SANDBOX',
        webhookUrl: String(d.webhookUrl || ''),
        publishableKey: String(d.publishableKey),
        secretKeyHint: String(d.secretKeyHint),
        enabledMethods: Array.isArray(d.enabledMethods) ? d.enabledMethods : ['CARD', 'UPI'],
        maxTransactionAmount: Number(d.maxTransactionAmount),
        threeDsThreshold: Number(d.threeDsThreshold),
        velocityLimitPerMin: Number(d.velocityLimitPerMin),
        codMaxAmount: Number(d.codMaxAmount),
        blockedBins: Array.isArray(d.blockedBins) ? d.blockedBins : [],
        createdAt: toIsoString(d.createdAt),
        updatedAt: toIsoString(d.updatedAt),
      };
    } else {
      const defaults = createDefaultMerchantConfig(uid);
      if (email) {
        defaults.supportEmail = clampString(email, 120);
      }
      await setDoc(doc(db, 'merchants', uid), {
        ownerId: uid,
        brandName: clampString(defaults.brandName, 80),
        supportEmail: clampString(defaults.supportEmail, 120),
        accentColor: defaults.accentColor,
        currency: defaults.currency,
        upiVpa: clampString(defaults.upiVpa, 100),
        upiVerificationMode: defaults.upiVerificationMode,
        payoutAccountName: clampString(defaults.payoutAccountName, 100),
        payoutBankName: clampString(defaults.payoutBankName, 100),
        payoutAccountNumber: clampString(defaults.payoutAccountNumber, 40),
        payoutIfscOrSwift: clampString(defaults.payoutIfscOrSwift, 32),
        cardAcquirer: defaults.cardAcquirer,
        webhookUrl: clampString(defaults.webhookUrl, 300),
        publishableKey: clampString(defaults.publishableKey, 80),
        secretKeyHint: clampString(defaults.secretKeyHint, 32),
        enabledMethods: defaults.enabledMethods.slice(0, 5),
        maxTransactionAmount: defaults.maxTransactionAmount,
        threeDsThreshold: defaults.threeDsThreshold,
        velocityLimitPerMin: defaults.velocityLimitPerMin,
        codMaxAmount: defaults.codMaxAmount,
        blockedBins: defaults.blockedBins.slice(0, 50),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      config = defaults;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, merchantPath);
  }

  // 2. Load transactions (bounded to 50)
  let transactions: TransactionRecord[] = [];
  try {
    const txQuery = query(
      collection(db, 'transactions'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(txQuery);
    transactions = snap.docs
      .map((item) => {
        const d = item.data();
        return {
          id: item.id,
          ownerId: String(d.ownerId),
          orderId: String(d.orderId),
          amount: Number(d.amount),
          currency: d.currency,
          method: d.method,
          status: d.status,
          customerName: String(d.customerName),
          customerEmail: String(d.customerEmail),
          instrumentSummary: String(d.instrumentSummary),
          tokenId: String(d.tokenId || ''),
          utr: String(d.utr || ''),
          riskScore: Number(d.riskScore),
          riskDecision: d.riskDecision,
          riskReasons: Array.isArray(d.riskReasons) ? d.riskReasons : [],
          deviceFingerprint: String(d.deviceFingerprint),
          threeDsStatus: d.threeDsStatus,
          webhookStatus: d.webhookStatus,
          createdAt: toIsoString(d.createdAt),
          updatedAt: toIsoString(d.updatedAt),
        } as TransactionRecord;
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'transactions');
  }

  // 3. Load banned devices (bounded to 50)
  let bannedDevices: BannedDevice[] = [];
  try {
    const devQuery = query(
      collection(db, 'bannedDevices'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(devQuery);
    bannedDevices = snap.docs
      .map((item) => {
        const d = item.data();
        return {
          id: item.id,
          ownerId: String(d.ownerId),
          fingerprint: String(d.fingerprint),
          reason: String(d.reason),
          active: Boolean(d.active),
          createdAt: toIsoString(d.createdAt),
          updatedAt: toIsoString(d.updatedAt),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'bannedDevices');
  }

  // 4. Load webhook deliveries (bounded to 50)
  let webhooks: WebhookDelivery[] = [];
  try {
    const whQuery = query(
      collection(db, 'webhookDeliveries'),
      where('ownerId', '==', uid),
      limit(50)
    );
    const snap = await getDocs(whQuery);
    webhooks = snap.docs
      .map((item) => {
        const d = item.data();
        return {
          id: item.id,
          ownerId: String(d.ownerId),
          transactionId: String(d.transactionId),
          event: String(d.event),
          endpoint: String(d.endpoint),
          signature: String(d.signature),
          status: d.status,
          httpCode: Number(d.httpCode),
          payloadSummary: String(d.payloadSummary),
          createdAt: toIsoString(d.createdAt),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'webhookDeliveries');
  }

  return { config, transactions, bannedDevices, webhooks };
}

export async function saveMerchantConfigCloud(uid: string, cfg: MerchantConfig): Promise<void> {
  const db = getFirebaseDb();
  const path = `merchants/${uid}`;
  try {
    await updateDoc(doc(db, 'merchants', uid), {
      brandName: clampString(cfg.brandName, 80) || 'AegisPay Commerce',
      supportEmail: clampString(cfg.supportEmail, 120) || 'payments@aegispay.example',
      accentColor: /^#[0-9a-fA-F]{6}$/.test(cfg.accentColor) ? cfg.accentColor : '#1D4ED8',
      currency: cfg.currency,
      upiVpa: clampString(cfg.upiVpa, 100) || 'merchant@upi',
      upiVerificationMode:
        cfg.upiVerificationMode === 'AUTO_CAPTURE' ? 'AUTO_CAPTURE' : 'MANUAL_REVIEW',
      payoutAccountName: clampString(cfg.payoutAccountName, 100),
      payoutBankName: clampString(cfg.payoutBankName, 100),
      payoutAccountNumber: clampString(cfg.payoutAccountNumber, 40),
      payoutIfscOrSwift: clampString(cfg.payoutIfscOrSwift, 32),
      cardAcquirer:
        cfg.cardAcquirer === 'STRIPE' ||
        cfg.cardAcquirer === 'RAZORPAY' ||
        cfg.cardAcquirer === 'CASHFREE'
          ? cfg.cardAcquirer
          : 'SANDBOX',
      webhookUrl: clampString(cfg.webhookUrl, 300),
      publishableKey: clampString(cfg.publishableKey, 80),
      secretKeyHint: clampString(cfg.secretKeyHint, 32),
      enabledMethods: cfg.enabledMethods.length ? cfg.enabledMethods.slice(0, 5) : ['CARD'],
      maxTransactionAmount: Math.max(1, Math.min(10000000, Number(cfg.maxTransactionAmount) || 1)),
      threeDsThreshold: Math.max(0, Math.min(10000000, Number(cfg.threeDsThreshold) || 0)),
      velocityLimitPerMin: Math.max(1, Math.min(500, Number(cfg.velocityLimitPerMin) || 1)),
      codMaxAmount: Math.max(0, Math.min(1000000, Number(cfg.codMaxAmount) || 0)),
      blockedBins: cfg.blockedBins.map((b) => clampString(b, 12)).filter(Boolean).slice(0, 50),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createTransactionCloud(uid: string, tx: TransactionRecord): Promise<void> {
  const db = getFirebaseDb();
  const path = `transactions/${tx.id}`;
  try {
    await setDoc(doc(db, 'transactions', tx.id), {
      ownerId: uid,
      orderId: clampString(tx.orderId, 64),
      amount: Math.max(1, Math.min(10000000, Number(tx.amount))),
      currency: tx.currency,
      method: tx.method,
      status: tx.status,
      customerName: clampString(tx.customerName, 100) || 'Customer',
      customerEmail: clampString(tx.customerEmail, 120) || 'customer@example.com',
      instrumentSummary: clampString(tx.instrumentSummary, 120),
      tokenId: clampString(tx.tokenId, 80),
      utr: clampString(tx.utr, 48),
      riskScore: Math.max(0, Math.min(100, Number(tx.riskScore))),
      riskDecision: tx.riskDecision,
      riskReasons: tx.riskReasons.map((r) => clampString(r, 160)).slice(0, 10),
      deviceFingerprint: clampString(tx.deviceFingerprint, 128),
      threeDsStatus: tx.threeDsStatus,
      webhookStatus: tx.webhookStatus,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateTransactionCloud(
  txId: string,
  patch: Partial<Pick<TransactionRecord, 'status' | 'threeDsStatus' | 'utr' | 'webhookStatus'>>
): Promise<void> {
  const db = getFirebaseDb();
  const path = `transactions/${txId}`;
  try {
    await updateDoc(doc(db, 'transactions', txId), {
      ...patch,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createBannedDeviceCloud(uid: string, entry: BannedDevice): Promise<void> {
  const db = getFirebaseDb();
  const path = `bannedDevices/${entry.id}`;
  try {
    await setDoc(doc(db, 'bannedDevices', entry.id), {
      ownerId: uid,
      fingerprint: clampString(entry.fingerprint, 128),
      reason: clampString(entry.reason, 200),
      active: entry.active,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function toggleBannedDeviceCloud(deviceId: string, active: boolean): Promise<void> {
  const db = getFirebaseDb();
  const path = `bannedDevices/${deviceId}`;
  try {
    await updateDoc(doc(db, 'bannedDevices', deviceId), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteBannedDeviceCloud(deviceId: string): Promise<void> {
  const db = getFirebaseDb();
  const path = `bannedDevices/${deviceId}`;
  try {
    await deleteDoc(doc(db, 'bannedDevices', deviceId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function createWebhookDeliveryCloud(uid: string, item: WebhookDelivery): Promise<void> {
  const db = getFirebaseDb();
  const path = `webhookDeliveries/${item.id}`;
  try {
    await setDoc(doc(db, 'webhookDeliveries', item.id), {
      ownerId: uid,
      transactionId: clampString(item.transactionId, 128),
      event: clampString(item.event, 48),
      endpoint: clampString(item.endpoint, 300),
      signature: clampString(item.signature, 128),
      status: item.status,
      httpCode: Math.max(0, Math.min(599, Number(item.httpCode))),
      payloadSummary: clampString(item.payloadSummary, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
