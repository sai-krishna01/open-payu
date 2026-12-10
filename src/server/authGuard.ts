import crypto from 'node:crypto';

export interface RequestHeaderBag {
  authorization?: string | string[];
  origin?: string | string[];
  referer?: string | string[];
  host?: string | string[];
  'x-forwarded-host'?: string | string[];
  'x-requested-with'?: string | string[];
  'x-aegispay-bridge-secret'?: string | string[];
  'sec-fetch-site'?: string | string[];
}

export interface MerchantAuthConfig {
  envApiKey: string;
  envBridgeSecret: string;
  allowBridgeSecret?: boolean;
}

export interface ConsoleBootstrapPayload {
  apiKeyConfigured: boolean;
  bridgeSecretConfigured: boolean;
  webhookSecretConfigured: boolean;
  gatewayOrigin: string;
  zeroKeyCheckoutEnabled: boolean;
}

function firstHeaderValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  return String(value || '').trim();
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Verifies that an incoming browser request originated from the same host
 * as the gateway itself (never trusts missing Origin/Referer or cross-site fetches).
 */
export function isSameOriginBrowserRequest(headers: RequestHeaderBag): boolean {
  const host = firstHeaderValue(headers['x-forwarded-host'] || headers.host)
    .split(',')[0]
    .trim()
    .toLowerCase();
  if (!host) return false;

  const secFetchSite = firstHeaderValue(headers['sec-fetch-site']).toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin') {
    return false;
  }

  const origin = firstHeaderValue(headers.origin);
  const referer = firstHeaderValue(headers.referer);
  const candidate = origin || referer;

  // Browsers omit Origin on same-origin GET/SSE requests and privacy proxies may strip Referer.
  // Sec-Fetch-Site is a browser-enforced forbidden header that cannot be forged by cross-origin scripts.
  if (!candidate) {
    return secFetchSite === 'same-origin';
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return parsed.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

/**
 * Authorizes merchant console and backend API calls without ever issuing or
 * leaking plaintext session tokens in HTTP responses.
 *
 * - When GATEWAY_API_KEY is configured in server environment variables, callers
 *   MUST present `Authorization: Bearer <GATEWAY_API_KEY>` (or a matching
 *   `X-AegisPay-Bridge-Secret` on bank-alert ingestion routes).
 * - When GATEWAY_API_KEY is unset (local open-source preview/sandbox), same-origin
 *   console requests presenting the custom CSRF-resistant header
 *   `X-Requested-With: AegisPayConsole` are permitted while cross-origin callers remain blocked.
 */
export function evaluateMerchantAuthorization(
  headers: RequestHeaderBag,
  config: MerchantAuthConfig
): boolean {
  const authHeader = firstHeaderValue(headers.authorization);
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const bridgeHeader = firstHeaderValue(headers['x-aegispay-bridge-secret']);
  const envApiKey = config.envApiKey.trim();
  const envBridgeSecret = config.envBridgeSecret.trim();

  if (envApiKey && bearer && timingSafeEqualStr(bearer, envApiKey)) {
    return true;
  }

  if (config.allowBridgeSecret && envBridgeSecret && bridgeHeader) {
    if (timingSafeEqualStr(bridgeHeader, envBridgeSecret)) {
      return true;
    }
  }

  if (
    !envApiKey &&
    isSameOriginBrowserRequest(headers) &&
    firstHeaderValue(headers['x-requested-with']) === 'AegisPayConsole'
  ) {
    return true;
  }

  return false;
}

/**
 * Builds a strictly secret-free console status response.
 * Accepts only booleans so raw credentials never enter the response builder.
 */
export function buildConsoleBootstrapPayload(input: {
  hasApiKey: boolean;
  hasBridgeSecret: boolean;
  hasWebhookSigningKey: boolean;
  gatewayOrigin: string;
}): ConsoleBootstrapPayload {
  return {
    apiKeyConfigured: Boolean(input.hasApiKey),
    bridgeSecretConfigured: Boolean(input.hasBridgeSecret),
    webhookSecretConfigured: Boolean(input.hasWebhookSigningKey),
    gatewayOrigin: input.gatewayOrigin,
    zeroKeyCheckoutEnabled: true,
  };
}
