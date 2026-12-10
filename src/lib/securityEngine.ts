import type { PaymentMethod, RiskEvaluation } from '../types/gateway.ts';

export interface RiskEvaluationInput {
  amount: number;
  method: PaymentMethod;
  deviceFingerprint: string;
  bannedFingerprints: string[];
  recentAttemptsFromDevice: number;
  velocityLimitPerMin: number;
  maxTransactionAmount: number;
  threeDsThreshold: number;
  codMaxAmount: number;
  cardBin?: string;
  blockedBins: string[];
  customerEmail?: string;
}

export function evaluateRisk(input: RiskEvaluationInput): RiskEvaluation {
  let score = 8;
  const reasons: string[] = [];
  let hardBlock = false;
  let force3ds = false;

  if (input.bannedFingerprints.includes(input.deviceFingerprint)) {
    score = 100;
    hardBlock = true;
    reasons.push('Device fingerprint is on merchant ban list');
  }

  if (input.amount > input.maxTransactionAmount) {
    score = Math.min(100, score + 65);
    hardBlock = true;
    reasons.push(`Amount exceeds gateway ceiling (${input.maxTransactionAmount})`);
  }

  if (input.recentAttemptsFromDevice >= input.velocityLimitPerMin) {
    score = Math.min(100, score + 55);
    hardBlock = true;
    reasons.push(`Velocity threshold exceeded (${input.recentAttemptsFromDevice}/${input.velocityLimitPerMin} per min)`);
  } else if (input.recentAttemptsFromDevice >= Math.max(2, Math.floor(input.velocityLimitPerMin * 0.6))) {
    score = Math.min(100, score + 22);
    reasons.push('Elevated attempt velocity from device');
  }

  if (input.method === 'COD' && input.amount > input.codMaxAmount) {
    score = Math.min(100, score + 60);
    hardBlock = true;
    reasons.push(`Cash on Delivery exceeds allowed cap (${input.codMaxAmount})`);
  }

  if (input.method === 'CARD' && input.cardBin) {
    const cleanBin = input.cardBin.replace(/\D/g, '').slice(0, 6);
    if (input.blockedBins.some((b) => cleanBin.startsWith(b.trim()) && b.trim().length >= 4)) {
      score = Math.min(100, score + 75);
      hardBlock = true;
      reasons.push(`Card BIN ${cleanBin} matches blocked issuer prefix`);
    }
    if (input.amount >= input.threeDsThreshold) {
      score = Math.min(100, score + 18);
      force3ds = true;
      reasons.push(`3-D Secure challenge required above ${input.threeDsThreshold}`);
    }
  }

  if (input.customerEmail && /(tempmail|mailinator|guerrillamail|throwaway)/i.test(input.customerEmail)) {
    score = Math.min(100, score + 28);
    force3ds = input.method === 'CARD';
    reasons.push('Disposable email domain detected');
  }

  if (hardBlock || score >= 80) {
    return {
      score: Math.min(100, Math.max(score, 85)),
      decision: 'BLOCK',
      reasons: reasons.length ? reasons : ['Risk threshold exceeded'],
    };
  }

  if (input.method === 'CARD' && (force3ds || score >= 40)) {
    return {
      score,
      decision: 'CHALLENGE_3DS',
      reasons: reasons.length ? reasons : ['Step-up 3-D Secure authentication required'],
    };
  }

  return {
    score,
    decision: 'ALLOW',
    reasons: reasons.length ? reasons : ['All fraud and velocity checks passed'],
  };
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    lower === 'metadata.google.internal'
  ) {
    return true;
  }

  // IPv4 private / link-local / loopback ranges
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  }

  // IPv6 loopback, link-local, unique-local
  if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
    return true;
  }

  return false;
}

export function validateWebhookUrlSafe(rawUrl: string): { valid: boolean; reason?: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: true };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Webhook URL is not a valid URL.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'Webhook URL must use https:// or http://.' };
  }

  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Webhook URL must not embed credentials.' };
  }

  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return {
      valid: false,
      reason: 'Webhook URL cannot target localhost, loopback, metadata, or private network hosts.',
    };
  }

  return { valid: true };
}

export interface BrowserSignals {
  userAgent: string;
  platform: string;
  language: string;
  timezone: string;
  screen: string;
  cores: number;
}

export function computeClientFingerprint(signals: BrowserSignals): string {
  const canonical = [
    signals.userAgent.trim(),
    signals.platform.trim().toLowerCase(),
    signals.language.trim().toLowerCase(),
    signals.timezone.trim(),
    signals.screen.trim(),
    String(signals.cores || 0),
  ].join('|');

  // Deterministic 64-bit FNV-1a double-pass hex fingerprint for immediate UI use
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const part2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `fp_${part1}${part2}`;
}
