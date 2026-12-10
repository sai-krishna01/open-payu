import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { formatCurrency } from '../lib/paymentEngine';
import {
  buildUpiAppLaunchers,
  buildUpiLaunchPath,
  isSafeUpiHref,
  type UpiAppId,
} from '../lib/upiLinks';
import type { Currency } from '../types/gateway';

const SAFE_QR_MODE_STORAGE_KEY = 'aegispay_safe_qr_mode_v1';

interface UpiAppLauncherPanelProps {
  vpa: string;
  merchantName: string;
  amount: number;
  currency: Currency;
  orderId: string;
  qrDataUrl?: string;
  embedded?: boolean;
  sessionId?: string;
  copiedKey: string;
  onCopy: (key: string, value: string) => void;
}

export function UpiAppLauncherPanel({
  vpa,
  merchantName,
  amount,
  currency,
  orderId,
  qrDataUrl,
  embedded = false,
  sessionId = '',
  copiedKey,
  onCopy,
}: UpiAppLauncherPanelProps) {
  const [safeQrOnlyMode, setSafeQrOnlyMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem(SAFE_QR_MODE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [showSafetyGuide, setShowSafetyGuide] = useState(false);
  const [launchNotice, setLaunchNotice] = useState('');
  const [lastAttemptedApp, setLastAttemptedApp] = useState('');
  const launchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (launchTimerRef.current) {
        window.clearTimeout(launchTimerRef.current);
      }
    };
  }, []);

  const insideIframe = useMemo(() => {
    if (embedded) return true;
    if (typeof window === 'undefined') return false;
    try {
      return window.self !== window.top;
    } catch {
      return true;
    }
  }, [embedded]);

  const userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location.origin ? window.location.origin : '';

  const launchers = useMemo(
    () =>
      buildUpiAppLaunchers({
        vpa,
        merchantName,
        amount,
        orderId,
        currency,
        userAgent,
        fallbackOrigin,
        sessionId,
      }),
    [vpa, merchantName, amount, orderId, currency, userAgent, fallbackOrigin, sessionId]
  );

  function getLauncherHref(appId: UpiAppId, directHref: string): string {
    // Inside cross-origin/sandboxed iframes (such as preview frames or third-party store widgets),
    // mobile browsers silently block `upi://` and `intent://` links. Routing via a same-origin
    // top-level `/upi-launch?...` tab (`target="_blank"`) breaks out cleanly so the UPI app opens!
    if (insideIframe) {
      return buildUpiLaunchPath({
        sessionId,
        vpa,
        merchantName,
        amount,
        orderId,
        currency,
        app: appId,
      });
    }
    return directHref;
  }

  function toggleSafeQrOnlyMode() {
    setSafeQrOnlyMode((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SAFE_QR_MODE_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // Ignore storage errors in private mode
      }
      if (next) {
        setLaunchNotice('');
      }
      return next;
    });
  }

  function handleSaveQrImage() {
    if (!qrDataUrl || !qrDataUrl.startsWith('data:image/png;base64,')) return;
    const link = document.createElement('a');
    link.href = qrDataUrl;
    const safeOrder = orderId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'payment';
    link.download = `aegispay-upi-qr-${safeOrder}.png`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setLaunchNotice(
      'QR image saved. Open Google Pay, PhonePe, Paytm, or BHIM -> tap Scan QR -> choose Upload from Gallery.'
    );
  }

  function handleLaunchClick(
    e: React.MouseEvent<HTMLAnchorElement>,
    directHref: string,
    appLabel: string
  ) {
    if (!insideIframe && !isSafeUpiHref(directHref)) {
      e.preventDefault();
      return;
    }

    setLastAttemptedApp(appLabel);
    setLaunchNotice(
      insideIframe
        ? `Opening ${appLabel} in a top-level mobile launcher tab...`
        : `Opening ${appLabel}...`
    );

    if (launchTimerRef.current) {
      window.clearTimeout(launchTimerRef.current);
    }
    if (!insideIframe) {
      launchTimerRef.current = window.setTimeout(() => {
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
          setLaunchNotice(
            `${appLabel} did not open automatically here. If you are on mobile, try "Open & Enter Amount Manually" or "Standalone UPI Launcher" below, or tap "Save QR" and scan from your UPI app's Gallery.`
          );
        }
      }, 1600);
    }
  }

  const formattedAmountNumeric = Math.max(1, Number(amount) || 1).toFixed(2);
  const formattedCurrencyDisplay = formatCurrency(Math.max(1, Number(amount) || 1), currency);
  const standaloneLaunchPath = buildUpiLaunchPath({
    sessionId,
    vpa,
    merchantName,
    amount,
    orderId,
    currency,
    app: 'upi',
  });

  return (
    <div className="space-y-3">
      {/* Direct UPI App Launchers (unless buyer switched to Safe QR-Only Mode) */}
      {!safeQrOnlyMode && launchers ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={getLauncherHref('upi', launchers.primaryHref)}
              target={insideIframe ? '_blank' : undefined}
              rel={insideIframe ? 'noopener noreferrer' : undefined}
              onClick={(e) => handleLaunchClick(e, launchers.primaryHref, 'UPI App')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Open in UPI App
            </a>

            {qrDataUrl && (
              <button
                type="button"
                onClick={handleSaveQrImage}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Save QR
              </button>
            )}

            <button
              type="button"
              onClick={() => onCopy('amount', formattedAmountNumeric)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              {copiedKey === 'amount' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" aria-hidden="true" />
                  Amount Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  Copy {formattedCurrencyDisplay}
                </>
              )}
            </button>
          </div>

          {/* Direct App-Specific Launchers (Android Package Intents / iOS Deep Links / Iframe Breakout) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 mr-0.5">Pay directly with:</span>
            {launchers.apps.map((app) => (
              <a
                key={app.id}
                href={getLauncherHref(app.id, app.href)}
                target={insideIframe ? '_blank' : undefined}
                rel={insideIframe ? 'noopener noreferrer' : undefined}
                onClick={(e) => handleLaunchClick(e, app.href, app.label)}
                className="inline-flex items-center px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-colors whitespace-nowrap"
              >
                {app.label}
              </a>
            ))}
          </div>

          {/* Alternate direct launch options for strict P2P UPI limits or embedded browsers */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
            <a
              href={insideIframe ? standaloneLaunchPath : launchers.noAmountUpiUri}
              target={insideIframe ? '_blank' : undefined}
              rel={insideIframe ? 'noopener noreferrer' : undefined}
              onClick={(e) =>
                handleLaunchClick(e, launchers.noAmountUpiUri, 'UPI App (Manual Amount)')
              }
              className="font-medium text-blue-700 hover:underline"
            >
              Open &amp; Enter Amount Manually
            </a>
            <span className="text-slate-300" aria-hidden="true">
              ·
            </span>
            <a
              href={standaloneLaunchPath}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-slate-600 hover:text-slate-900 hover:underline"
            >
              Standalone UPI Launcher
            </a>
          </div>
        </div>
      ) : (
        <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-lg space-y-2">
          <p className="text-xs font-medium text-emerald-900">
            Safe QR-Only Mode Active (No Browser App Deep Links)
          </p>
          <p className="text-[11px] text-emerald-800 leading-relaxed">
            Scan the QR code from another phone, or tap <strong>Save QR</strong> below and upload it inside Google Pay / PhonePe / Paytm &rarr; <strong>Scan QR &rarr; Gallery</strong>.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {qrDataUrl && (
              <button
                type="button"
                onClick={handleSaveQrImage}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                Save QR for Gallery Scan
              </button>
            )}
            <button
              type="button"
              onClick={() => onCopy('amount', formattedAmountNumeric)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              {copiedKey === 'amount' ? 'Amount Copied' : `Copy Amount (${formattedAmountNumeric})`}
            </button>
          </div>
        </div>
      )}

      {/* Smart Launch Feedback Banner */}
      {launchNotice && (
        <div
          role="status"
          className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-900 leading-relaxed space-y-1.5"
        >
          <p>{launchNotice}</p>
          {lastAttemptedApp && launchers && (
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={standaloneLaunchPath}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-blue-800 hover:underline"
              >
                Open Standalone UPI Launcher
              </a>
              <span className="text-amber-300" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => onCopy('uri', launchers.standardUpiUri)}
                className="font-medium text-blue-800 hover:underline"
              >
                {copiedKey === 'uri' ? 'UPI Link Copied' : 'Copy UPI Link'}
              </button>
              <span className="text-amber-300" aria-hidden="true">
                ·
              </span>
              <button
                type="button"
                onClick={() => setShowSafetyGuide(true)}
                className="font-medium text-amber-900 underline"
              >
                Seeing an Accessibility warning?
              </button>
            </div>
          )}
        </div>
      )}

      {/* Collapsible UPI Security & Accessibility Warning Guide + Safe Mode Switch */}
      <div className="border border-slate-200 rounded-lg bg-slate-50/70 overflow-hidden">
        <button
          type="button"
          aria-expanded={showSafetyGuide}
          onClick={() => setShowSafetyGuide((open) => !open)}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-[11px] font-medium text-slate-700 hover:bg-slate-100/70 transition-colors"
        >
          <span className="inline-flex items-center gap-1.5">
            <ShieldAlert className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
            <span>
              UPI app not opening or showing &ldquo;Accessibility permission detected&rdquo;?
            </span>
          </span>
          {showSafetyGuide ? (
            <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
          )}
        </button>

        {showSafetyGuide && (
          <div className="px-3 pb-3 pt-2 border-t border-slate-200 bg-white space-y-3 text-[11px] text-slate-600 leading-relaxed">
            <div className="flex items-center justify-between gap-3 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
              <div>
                <p className="font-semibold text-slate-900">Safe QR-Only Mode</p>
                <p className="text-[11px] text-slate-500">
                  Turn on to hide browser UPI deep links and pay via QR Gallery Scan or Copy UPI ID.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={safeQrOnlyMode}
                aria-label="Toggle Safe QR-Only Mode"
                onClick={toggleSafeQrOnlyMode}
                className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border whitespace-nowrap shrink-0 transition-colors ${
                  safeQrOnlyMode
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                {safeQrOnlyMode ? 'Enabled' : 'Disabled'}
              </button>
            </div>

            <div className="space-y-1.5">
              <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-slate-500 shrink-0" aria-hidden="true" />
                How to fix &ldquo;Accessibility permission detected&rdquo; in PhonePe / GPay / Paytm
              </p>
              <p>
                Android banking and UPI apps block payments whenever <strong>any third-party app</strong> on your phone has Android <strong>Accessibility Service</strong> enabled (such as screen overlays, auto-clickers, or SMS/automation forwarders). For your security, web browsers cannot enable or disable Android OS Accessibility permissions directly.
              </p>
              <ol className="list-decimal pl-4 space-y-1 text-slate-700">
                <li>
                  Open your phone&apos;s <strong>Settings</strong> &rarr; <strong>Accessibility</strong> &rarr; <strong>Downloaded apps</strong> (or <strong>Installed services</strong>).
                </li>
                <li>
                  Turn <strong>OFF</strong> Accessibility permission for third-party apps (especially automation/forwarder or screen-overlay utilities).
                </li>
                <li>
                  Reopen your UPI app and tap <strong>Open in UPI App</strong> again, or tap <strong>Save QR</strong> and scan it from your UPI app&apos;s Gallery.
                </li>
              </ol>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
