import fs from 'node:fs';
import path from 'node:path';
import {
  createDefaultMerchantConfig,
  createSeedBannedDevices,
  createSeedTransactions,
  createSeedWebhookDeliveries,
} from '../lib/seedData.ts';
import type {
  BannedDevice,
  Currency,
  MerchantConfig,
  PaymentMethod,
  TransactionRecord,
  WebhookDelivery,
} from '../types/gateway.ts';

export interface PersistedConsoleState {
  version: 1;
  config: MerchantConfig;
  transactions: TransactionRecord[];
  bannedDevices: BannedDevice[];
  webhooks: WebhookDelivery[];
  updatedAt: string;
}

const VALID_CURRENCIES = new Set<Currency>(['INR', 'USD', 'EUR']);
const VALID_METHODS = new Set<PaymentMethod>(['CARD', 'UPI', 'NETBANKING', 'WALLET', 'COD']);

function clampStr(val: unknown, maxLen: number, fallback = ''): string {
  if (typeof val !== 'string') return fallback;
  return val.trim().slice(0, maxLen);
}

function sanitizeConfig(input: unknown, current: MerchantConfig): MerchantConfig {
  if (!input || typeof input !== 'object') return current;
  const raw = input as Partial<MerchantConfig>;
  const accent =
    typeof raw.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accentColor.trim())
      ? raw.accentColor.trim()
      : current.accentColor;
  const currency = VALID_CURRENCIES.has(raw.currency as Currency)
    ? (raw.currency as Currency)
    : current.currency;
  const methods = Array.isArray(raw.enabledMethods)
    ? raw.enabledMethods.filter((m): m is PaymentMethod => VALID_METHODS.has(m as PaymentMethod))
    : current.enabledMethods;

  return {
    ...current,
    ownerId: 'self_hosted_merchant',
    brandName: clampStr(raw.brandName, 80, current.brandName) || current.brandName,
    supportEmail: clampStr(raw.supportEmail, 120, current.supportEmail) || current.supportEmail,
    accentColor: accent,
    currency,
    upiVpa: clampStr(raw.upiVpa, 100, current.upiVpa) || current.upiVpa,
    upiVerificationMode:
      raw.upiVerificationMode === 'AUTO_CAPTURE' ? 'AUTO_CAPTURE' : 'MANUAL_REVIEW',
    payoutAccountName: clampStr(raw.payoutAccountName, 100, current.payoutAccountName),
    payoutBankName: clampStr(raw.payoutBankName, 100, current.payoutBankName),
    payoutAccountNumber: clampStr(raw.payoutAccountNumber, 40, current.payoutAccountNumber),
    payoutIfscOrSwift: clampStr(raw.payoutIfscOrSwift, 32, current.payoutIfscOrSwift).toUpperCase(),
    cardAcquirer: 'SANDBOX',
    webhookUrl: clampStr(raw.webhookUrl, 300, current.webhookUrl),
    enabledMethods: methods.length > 0 ? methods.slice(0, 5) : ['CARD', 'UPI'],
    maxTransactionAmount: Math.max(
      1,
      Math.min(10_000_000, Number(raw.maxTransactionAmount) || current.maxTransactionAmount)
    ),
    threeDsThreshold: Math.max(
      0,
      Math.min(10_000_000, Number(raw.threeDsThreshold ?? current.threeDsThreshold))
    ),
    velocityLimitPerMin: Math.max(
      1,
      Math.min(500, Number(raw.velocityLimitPerMin) || current.velocityLimitPerMin)
    ),
    codMaxAmount: Math.max(
      0,
      Math.min(1_000_000, Number(raw.codMaxAmount ?? current.codMaxAmount))
    ),
    blockedBins: Array.isArray(raw.blockedBins)
      ? raw.blockedBins
          .map((b) => clampStr(b, 12))
          .filter((b) => /^\d{4,12}$/.test(b))
          .slice(0, 50)
      : current.blockedBins,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Self-hosted disk-backed console state store (`data/gateway-state.json`).
 * Persists merchant branding, receiving accounts, fraud rules, banned devices,
 * ledger transactions, and webhook outbox logs with zero Firebase or external DB keys.
 */
export class ConsoleStateStore {
  private readonly filePath: string;
  private state: PersistedConsoleState;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this.state = this.loadOrSeed();
  }

  private createSeedState(): PersistedConsoleState {
    const ownerId = 'self_hosted_merchant';
    return {
      version: 1,
      config: createDefaultMerchantConfig(ownerId),
      transactions: createSeedTransactions(ownerId),
      bannedDevices: createSeedBannedDevices(ownerId),
      webhooks: createSeedWebhookDeliveries(ownerId),
      updatedAt: new Date().toISOString(),
    };
  }

  private loadOrSeed(): PersistedConsoleState {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedConsoleState>;
        const seed = this.createSeedState();
        return {
          version: 1,
          config: sanitizeConfig(parsed.config, seed.config),
          transactions: Array.isArray(parsed.transactions)
            ? parsed.transactions.slice(0, 200)
            : seed.transactions,
          bannedDevices: Array.isArray(parsed.bannedDevices)
            ? parsed.bannedDevices.slice(0, 100)
            : seed.bannedDevices,
          webhooks: Array.isArray(parsed.webhooks)
            ? parsed.webhooks.slice(0, 200)
            : seed.webhooks,
          updatedAt:
            typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
        };
      }
    } catch {
      // Fall through to deterministic seed state
    }

    const seeded = this.createSeedState();
    this.persist(seeded);
    return seeded;
  }

  private persist(next: PersistedConsoleState): void {
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Keep running in memory if disk is read-only
    }
  }

  public getState(): PersistedConsoleState {
    return {
      ...this.state,
      config: { ...this.state.config, enabledMethods: [...this.state.config.enabledMethods], blockedBins: [...this.state.config.blockedBins] },
      transactions: this.state.transactions.map((t) => ({ ...t })),
      bannedDevices: this.state.bannedDevices.map((d) => ({ ...d })),
      webhooks: this.state.webhooks.map((w) => ({ ...w })),
    };
  }

  public saveConfig(partial: unknown): MerchantConfig {
    const nextConfig = sanitizeConfig(partial, this.state.config);
    this.state = {
      ...this.state,
      config: nextConfig,
      updatedAt: new Date().toISOString(),
    };
    this.persist(this.state);
    return { ...nextConfig };
  }

  public upsertTransaction(tx: TransactionRecord): TransactionRecord {
    const normalized: TransactionRecord = {
      ...tx,
      id: clampStr(tx.id, 80) || `tx_${Date.now().toString(36)}`,
      ownerId: 'self_hosted_merchant',
      orderId: clampStr(tx.orderId, 64),
      amount: Math.max(1, Math.min(10_000_000, Number(tx.amount) || 1)),
      customerName: clampStr(tx.customerName, 100) || 'Customer',
      customerEmail: clampStr(tx.customerEmail, 120) || 'customer@example.com',
      instrumentSummary: clampStr(tx.instrumentSummary, 120),
      tokenId: clampStr(tx.tokenId, 80),
      utr: clampStr(tx.utr, 48),
      riskReasons: Array.isArray(tx.riskReasons)
        ? tx.riskReasons.map((r) => clampStr(r, 160)).slice(0, 10)
        : [],
      deviceFingerprint: clampStr(tx.deviceFingerprint, 128),
      updatedAt: new Date().toISOString(),
    };

    const existingIdx = this.state.transactions.findIndex((t) => t.id === normalized.id);
    const nextList =
      existingIdx >= 0
        ? this.state.transactions.map((t, i) => (i === existingIdx ? normalized : t))
        : [normalized, ...this.state.transactions].slice(0, 200);

    this.state = {
      ...this.state,
      transactions: nextList,
      updatedAt: new Date().toISOString(),
    };
    this.persist(this.state);
    return normalized;
  }

  public setBannedDevices(devices: BannedDevice[]): BannedDevice[] {
    const cleaned = devices
      .slice(0, 100)
      .map((d) => ({
        id: clampStr(d.id, 64) || `ban_${Date.now().toString(36)}`,
        ownerId: 'self_hosted_merchant',
        fingerprint: clampStr(d.fingerprint, 128),
        reason: clampStr(d.reason, 200),
        active: Boolean(d.active),
        createdAt: clampStr(d.createdAt, 64) || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }))
      .filter((d) => d.fingerprint.length > 0);

    this.state = {
      ...this.state,
      bannedDevices: cleaned,
      updatedAt: new Date().toISOString(),
    };
    this.persist(this.state);
    return cleaned;
  }

  public addWebhook(delivery: WebhookDelivery): WebhookDelivery {
    const normalized: WebhookDelivery = {
      id: clampStr(delivery.id, 64) || `whd_${Date.now().toString(36)}`,
      ownerId: 'self_hosted_merchant',
      transactionId: clampStr(delivery.transactionId, 128),
      event: clampStr(delivery.event, 48) || 'payment.captured',
      endpoint: clampStr(delivery.endpoint, 300),
      signature: clampStr(delivery.signature, 128),
      status:
        delivery.status === 'DELIVERED' || delivery.status === 'FAILED'
          ? delivery.status
          : 'SIMULATED',
      httpCode: Math.max(0, Math.min(599, Number(delivery.httpCode) || 0)),
      payloadSummary: clampStr(delivery.payloadSummary, 1000),
      createdAt: clampStr(delivery.createdAt, 64) || new Date().toISOString(),
    };

    const nextWebhooks = [
      normalized,
      ...this.state.webhooks.filter((w) => w.id !== normalized.id),
    ].slice(0, 200);

    this.state = {
      ...this.state,
      webhooks: nextWebhooks,
      updatedAt: new Date().toISOString(),
    };
    this.persist(this.state);
    return normalized;
  }
}
