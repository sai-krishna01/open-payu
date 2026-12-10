export type UpiPlatform = 'android_chrome' | 'android' | 'ios' | 'desktop';

export type UpiAppId = 'upi' | 'gpay' | 'phonepe' | 'paytm' | 'bhim';

export interface UpiLauncherOption {
  id: Exclude<UpiAppId, 'upi'>;
  label: string;
  href: string;
  fallbackUri: string;
}

export interface UpiAppLauncherSet {
  platform: UpiPlatform;
  primaryHref: string;
  standardUpiUri: string;
  noAmountUpiUri: string;
  androidChooserIntent: string;
  apps: UpiLauncherOption[];
}

export const SAFE_VPA_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,40}$/;

const ALLOWED_INTENT_PACKAGES =
  '(?:com\\.google\\.android\\.apps\\.nbu\\.paisa\\.user|com\\.phonepe\\.app|net\\.one97\\.paytm|in\\.org\\.npci\\.upiapp)';

const SAFE_UPI_HREF_REGEX = new RegExp(
  `^(?:upi://pay\\?|tez://upi/pay\\?|gpay://upi/pay\\?|phonepe://pay\\?|paytmmp://pay\\?|intent://(?:upi/)?pay\\?[^"'<>\\s]+#Intent;scheme=(?:upi|tez|phonepe|paytmmp);(?:action=android\\.intent\\.action\\.VIEW;)?(?:package=${ALLOWED_INTENT_PACKAGES};)?(?:S\\.browser_fallback_url=https?%3A%2F%2F[^"'<>\\s;]+;)?end$)`,
  'i'
);

export function detectUpiPlatform(userAgent = ''): UpiPlatform {
  const ua = String(userAgent || '');
  if (/android/i.test(ua)) {
    const isChrome =
      /chrome\/\d+/i.test(ua) &&
      !/\bwv\b|; wv\)/i.test(ua) &&
      !/firefox|edg|opr|samsungbrowser/i.test(ua);
    return isChrome ? 'android_chrome' : 'android';
  }
  if (/iphone|ipad|ipod/i.test(ua)) {
    return 'ios';
  }
  return 'desktop';
}

/**
 * Encodes UPI query parameters using RFC-3986 `%20` (never `+`), because
 * PhonePe, Paytm, and BHIM reject or misparse `+` in merchant names and notes.
 * Omits `tr` by default on direct personal-VPA intents so UPI apps do not fail
 * merchant-signature checks while still carrying the order ID inside `tn`.
 */
export function buildCleanUpiQuery(params: {
  vpa: string;
  merchantName: string;
  amount?: number;
  orderId: string;
  currency?: string;
  includeTr?: boolean;
  includeAmount?: boolean;
}): string {
  const safeVpa = String(params.vpa || '').trim();
  const safeName =
    String(params.merchantName || 'Merchant')
      .replace(/[\r\n\t]+/g, ' ')
      .trim()
      .slice(0, 50) || 'Merchant';
  const safeOrder =
    String(params.orderId || 'ORDER')
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 35) || 'ORDER';
  const safeCurrency =
    params.currency === 'USD' || params.currency === 'EUR' ? params.currency : 'INR';

  const pairs: [string, string][] = [
    ['pa', safeVpa],
    ['pn', safeName],
  ];

  if (params.includeTr) {
    pairs.push(['tr', safeOrder]);
  }

  if (params.includeAmount !== false) {
    const numericAmt = Number(params.amount);
    const formattedAmt = (Number.isFinite(numericAmt) && numericAmt > 0 ? numericAmt : 1).toFixed(
      2
    );
    pairs.push(['am', formattedAmt]);
  }

  pairs.push(['cu', safeCurrency]);
  pairs.push(['tn', `Order ${safeOrder}`]);

  return pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

export function isSafeUpiHref(href: string): boolean {
  const trimmed = String(href || '').trim();
  if (!trimmed || trimmed.length > 1536) return false;
  if (/[\r\n\0<>'"`]/.test(trimmed)) return false;
  if (/^(?:javascript|data|vbscript|file|blob):/i.test(trimmed)) return false;
  return SAFE_UPI_HREF_REGEX.test(trimmed);
}

/**
 * Builds a same-origin top-level `/upi-launch?...` path used to break out of
 * cross-origin / sandboxed iframes (such as preview frames or embedded store widgets)
 * where mobile browsers silently block `upi://` and `intent://` navigation.
 */
export function buildUpiLaunchPath(params: {
  sessionId?: string;
  vpa: string;
  merchantName: string;
  amount: number;
  orderId: string;
  currency?: string;
  app?: UpiAppId;
}): string {
  const q = new URLSearchParams();
  const cleanSession = String(params.sessionId || '').trim();
  if (/^cs_[a-zA-Z0-9_-]{8,48}$/.test(cleanSession)) {
    q.set('session', cleanSession);
  } else {
    q.set('pa', String(params.vpa || '').trim());
    q.set('pn', String(params.merchantName || 'Merchant').trim().slice(0, 50));
    const numericAmt = Number(params.amount);
    q.set('am', (Number.isFinite(numericAmt) && numericAmt > 0 ? numericAmt : 1).toFixed(2));
    q.set('cu', params.currency === 'USD' || params.currency === 'EUR' ? params.currency : 'INR');
    q.set(
      'ord',
      String(params.orderId || 'ORDER')
        .replace(/[^a-zA-Z0-9_-]/g, '')
        .slice(0, 35) || 'ORDER'
    );
  }
  const app = params.app || 'upi';
  if (app === 'upi' || app === 'gpay' || app === 'phonepe' || app === 'paytm' || app === 'bhim') {
    q.set('app', app);
  }
  return `/upi-launch?${q.toString()}`;
}

function buildAndroidPackageIntent(
  qs: string,
  pkg: string,
  fallbackUrl?: string
): string {
  const fallbackPart =
    fallbackUrl && /^https?:\/\//i.test(fallbackUrl)
      ? `S.browser_fallback_url=${encodeURIComponent(fallbackUrl)};`
      : '';
  return `intent://pay?${qs}#Intent;scheme=upi;action=android.intent.action.VIEW;package=${pkg};${fallbackPart}end`;
}

/**
 * Builds platform-aware, validated UPI deep links:
 * - `primaryHref`: standard `upi://pay?...` which opens the native OS UPI chooser
 *   across Android Chrome, Samsung Internet, Firefox, WebViews, and iOS.
 * - `androidChooserIntent`: Android `intent://pay?...#Intent;scheme=upi;action=android.intent.action.VIEW;end`
 * - `apps`: Android Chrome uses NPCI-standard `scheme=upi` + `action=VIEW` + `package=...`
 *   with safe HTTPS `S.browser_fallback_url` (never crashes if app isn't installed);
 *   Android WebViews use app schemes (`tez://`, `phonepe://`, `paytmmp://`, `upi://`);
 *   iOS uses `gpay://`, `phonepe://`, `paytmmp://`, `upi://`.
 */
export function buildUpiAppLaunchers(params: {
  vpa: string;
  merchantName: string;
  amount: number;
  orderId: string;
  currency?: string;
  userAgent?: string;
  fallbackOrigin?: string;
  sessionId?: string;
}): UpiAppLauncherSet | null {
  const safeVpa = String(params.vpa || '').trim();
  if (!SAFE_VPA_REGEX.test(safeVpa)) {
    return null;
  }

  const platform = detectUpiPlatform(params.userAgent);
  const qs = buildCleanUpiQuery({
    vpa: safeVpa,
    merchantName: params.merchantName,
    amount: params.amount,
    orderId: params.orderId,
    currency: params.currency,
    includeTr: false,
    includeAmount: true,
  });

  const qsNoAmount = buildCleanUpiQuery({
    vpa: safeVpa,
    merchantName: params.merchantName,
    orderId: params.orderId,
    currency: params.currency,
    includeTr: false,
    includeAmount: false,
  });

  const standardUpiUri = `upi://pay?${qs}`;
  const noAmountUpiUri = `upi://pay?${qsNoAmount}`;
  const safeOrigin =
    params.fallbackOrigin && /^https?:\/\/[^/\s]+$/i.test(params.fallbackOrigin.replace(/\/+$/, ''))
      ? params.fallbackOrigin.replace(/\/+$/, '')
      : '';
  const fallbackHttpsUrl = safeOrigin
    ? `${safeOrigin}${buildUpiLaunchPath({
        sessionId: params.sessionId,
        vpa: safeVpa,
        merchantName: params.merchantName,
        amount: params.amount,
        orderId: params.orderId,
        currency: params.currency,
        app: 'upi',
      })}`
    : '';

  const fallbackPart = fallbackHttpsUrl
    ? `S.browser_fallback_url=${encodeURIComponent(fallbackHttpsUrl)};`
    : '';
  const androidChooserIntent = `intent://pay?${qs}#Intent;scheme=upi;action=android.intent.action.VIEW;${fallbackPart}end`;

  const apps: UpiLauncherOption[] = [
    {
      id: 'gpay',
      label: 'Google Pay',
      href:
        platform === 'android_chrome'
          ? buildAndroidPackageIntent(
              qs,
              'com.google.android.apps.nbu.paisa.user',
              fallbackHttpsUrl
            )
          : platform === 'android'
            ? `tez://upi/pay?${qs}`
            : platform === 'ios'
              ? `gpay://upi/pay?${qs}`
              : standardUpiUri,
      fallbackUri: standardUpiUri,
    },
    {
      id: 'phonepe',
      label: 'PhonePe',
      href:
        platform === 'android_chrome'
          ? buildAndroidPackageIntent(qs, 'com.phonepe.app', fallbackHttpsUrl)
          : platform === 'android' || platform === 'ios'
            ? `phonepe://pay?${qs}`
            : standardUpiUri,
      fallbackUri: standardUpiUri,
    },
    {
      id: 'paytm',
      label: 'Paytm',
      href:
        platform === 'android_chrome'
          ? buildAndroidPackageIntent(qs, 'net.one97.paytm', fallbackHttpsUrl)
          : platform === 'android' || platform === 'ios'
            ? `paytmmp://pay?${qs}`
            : standardUpiUri,
      fallbackUri: standardUpiUri,
    },
    {
      id: 'bhim',
      label: 'BHIM',
      href:
        platform === 'android_chrome'
          ? buildAndroidPackageIntent(qs, 'in.org.npci.upiapp', fallbackHttpsUrl)
          : standardUpiUri,
      fallbackUri: standardUpiUri,
    },
  ];

  if (
    !isSafeUpiHref(standardUpiUri) ||
    !isSafeUpiHref(noAmountUpiUri) ||
    !isSafeUpiHref(androidChooserIntent)
  ) {
    return null;
  }
  if (apps.some((app) => !isSafeUpiHref(app.href))) {
    return null;
  }

  return {
    platform,
    primaryHref: standardUpiUri,
    standardUpiUri,
    noAmountUpiUri,
    androidChooserIntent,
    apps,
  };
}
