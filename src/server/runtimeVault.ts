import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { timingSafeEqualStr } from './authGuard.ts';

interface PersistedRuntimeSecrets {
  version: 1;
  signingSecret: string;
  bankHookId: string;
  bankHookEnabled: boolean;
  createdAt: string;
  rotatedAt: string;
}

const HOOK_ID_REGEX = /^hook_[0-9a-f]{32}$/;

function generateSigningSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

function generateBankHookId(): string {
  return `hook_${crypto.randomBytes(16).toString('hex')}`;
}

/**
 * Self-hosted server-only cryptographic state persisted inside `data/` (gitignored).
 * Eliminates any need for external env keys (`GATEWAY_WEBHOOK_SECRET`, `BANK_BRIDGE_SECRET`)
 * while keeping receipt confirmation proofs, HMAC-SHA256 webhook signatures, and
 * personal bank-SMS forwarder URLs stable across server restarts.
 */
export class RuntimeVault {
  private readonly filePath: string;
  private state: PersistedRuntimeSecrets;

  constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
    this.state = this.loadOrInitialize();
  }

  private loadOrInitialize(): PersistedRuntimeSecrets {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<PersistedRuntimeSecrets>;
        const signingSecret =
          typeof parsed.signingSecret === 'string' && parsed.signingSecret.length >= 32
            ? parsed.signingSecret
            : generateSigningSecret();
        const bankHookId =
          typeof parsed.bankHookId === 'string' && HOOK_ID_REGEX.test(parsed.bankHookId)
            ? parsed.bankHookId
            : generateBankHookId();
        const bankHookEnabled =
          typeof parsed.bankHookEnabled === 'boolean' ? parsed.bankHookEnabled : true;
        const now = new Date().toISOString();
        const normalized: PersistedRuntimeSecrets = {
          version: 1,
          signingSecret,
          bankHookId,
          bankHookEnabled,
          createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : now,
          rotatedAt: typeof parsed.rotatedAt === 'string' ? parsed.rotatedAt : now,
        };
        if (
          signingSecret !== parsed.signingSecret ||
          bankHookId !== parsed.bankHookId ||
          typeof parsed.bankHookEnabled !== 'boolean'
        ) {
          this.persist(normalized);
        }
        return normalized;
      }
    } catch {
      // Fall through to clean generation if file is corrupt
    }

    const now = new Date().toISOString();
    const fresh: PersistedRuntimeSecrets = {
      version: 1,
      signingSecret: generateSigningSecret(),
      bankHookId: generateBankHookId(),
      bankHookEnabled: true,
      createdAt: now,
      rotatedAt: now,
    };
    this.persist(fresh);
    return fresh;
  }

  private persist(next: PersistedRuntimeSecrets): void {
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Keep running in memory if filesystem is read-only
    }
  }

  /**
   * Returns the server-only HMAC signing key used for receipt proofs and webhooks.
   * Never expose this value in any HTTP response.
   */
  public getSigningSecret(): string {
    return this.state.signingSecret;
  }

  /**
   * Returns the opaque personal bank-alert hook identifier (e.g. `hook_<32-hex>`).
   */
  public getBankHookId(): string {
    return this.state.bankHookId;
  }

  public getBankHookPath(): string {
    return `/api/v1/bank-alerts/hook/${this.state.bankHookId}`;
  }

  public isBankHookEnabled(): boolean {
    return this.state.bankHookEnabled;
  }

  public setBankHookEnabled(enabled: boolean): boolean {
    const next: PersistedRuntimeSecrets = {
      ...this.state,
      bankHookEnabled: Boolean(enabled),
    };
    this.state = next;
    this.persist(next);
    return next.bankHookEnabled;
  }

  public isValidBankHookId(candidate: string): boolean {
    const clean = String(candidate || '').trim();
    if (!HOOK_ID_REGEX.test(clean)) return false;
    return timingSafeEqualStr(clean, this.state.bankHookId);
  }

  public rotateBankHookId(): string {
    const next: PersistedRuntimeSecrets = {
      ...this.state,
      bankHookId: generateBankHookId(),
      rotatedAt: new Date().toISOString(),
    };
    this.state = next;
    this.persist(next);
    return next.bankHookId;
  }
}
