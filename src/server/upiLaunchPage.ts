import {
  buildUpiAppLaunchers,
  isSafeUpiHref,
  type UpiAppId,
} from '../lib/upiLinks.ts';

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface UpiLaunchPageInput {
  vpa: string;
  merchantName: string;
  amount: number;
  currency: 'INR' | 'USD' | 'EUR';
  orderId: string;
  app: UpiAppId;
  sessionId?: string;
  origin: string;
  userAgent?: string;
  qrDataUrl?: string;
}

/**
 * Renders a fast, standalone, top-level HTTPS UPI App Launcher page (`/upi-launch`).
 * Opening this page in a top-level mobile browser tab bypasses cross-origin / sandboxed
 * iframe protocol blocks so `upi://pay?...` and Android `intent://` reliably open
 * Google Pay, PhonePe, Paytm, BHIM, Slice, and all installed UPI apps.
 */
export function renderUpiLaunchHtml(input: UpiLaunchPageInput): string | null {
  const launchers = buildUpiAppLaunchers({
    vpa: input.vpa,
    merchantName: input.merchantName,
    amount: input.amount,
    orderId: input.orderId,
    currency: input.currency,
    userAgent: input.userAgent,
    fallbackOrigin: input.origin,
    sessionId: input.sessionId,
  });

  if (!launchers) return null;

  const selectedApp = launchers.apps.find((a) => a.id === input.app);
  const autoTargetHref =
    selectedApp && isSafeUpiHref(selectedApp.href)
      ? selectedApp.href
      : launchers.primaryHref;

  const currencySymbol =
    input.currency === 'USD' ? '$' : input.currency === 'EUR' ? '€' : '₹';
  const formattedAmount = `${currencySymbol}${Math.max(1, Number(input.amount) || 1).toFixed(2)}`;
  const rawAmount = Math.max(1, Number(input.amount) || 1).toFixed(2);
  const backUrl =
    input.sessionId && /^cs_[a-zA-Z0-9_-]{8,48}$/.test(input.sessionId)
      ? `/?session=${encodeURIComponent(input.sessionId)}`
      : '/';

  const safeAutoTargetJson = JSON.stringify(autoTargetHref);
  const safeStandardUpiJson = JSON.stringify(launchers.standardUpiUri);
  const safeVpaJson = JSON.stringify(input.vpa.trim());
  const safeAmountJson = JSON.stringify(rawAmount);
  const safeBackUrl = escapeHtml(backUrl);

  const qrBlock =
    input.qrDataUrl && input.qrDataUrl.startsWith('data:image/png;base64,')
      ? `<div class="qr-box">
          <img src="${escapeHtml(input.qrDataUrl)}" alt="Scannable UPI QR Code" width="180" height="180" />
          <a href="${escapeHtml(input.qrDataUrl)}" download="aegispay-upi-qr-${escapeHtml(input.orderId.replace(/[^a-zA-Z0-9_-]/g, '') || 'payment')}.png" class="btn-secondary">Save QR for Gallery Scan</a>
        </div>`
      : '';

  const appButtonsHtml = launchers.apps
    .map(
      (app) =>
        `<a class="app-chip" href="${escapeHtml(app.href)}">${escapeHtml(app.label)}</a>`
    )
    .join('\n          ');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="referrer" content="no-referrer" />
  <title>Open UPI App — ${escapeHtml(input.merchantName)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #f8fafc;
      color: #0f172a;
      padding: 20px 16px 40px;
      line-height: 1.5;
    }
    .card {
      max-width: 460px;
      margin: 0 auto;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      overflow: hidden;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }
    .header {
      background: #1d4ed8;
      color: #ffffff;
      padding: 20px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
    }
    .header h1 { margin: 0; font-size: 16px; font-weight: 600; }
    .header .amt { font-size: 24px; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 2px; }
    .header .ord { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 12px; opacity: 0.9; text-align: right; }
    .body { padding: 20px; display: flex; flex-direction: column; gap: 16px; }
    .vpa-row {
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
    }
    .vpa-label { font-size: 11px; color: #64748b; }
    .vpa-value { font-family: ui-monospace, SFMono-Regular, monospace; font-size: 14px; font-weight: 600; word-break: break-all; }
    .btn-primary {
      display: block;
      width: 100%;
      text-align: center;
      text-decoration: none;
      background: #1d4ed8;
      color: #ffffff;
      font-weight: 600;
      font-size: 15px;
      padding: 14px 16px;
      border-radius: 10px;
      border: 0;
      cursor: pointer;
    }
    .btn-primary:active { opacity: 0.9; }
    .btn-secondary {
      display: inline-block;
      text-align: center;
      text-decoration: none;
      background: #ffffff;
      color: #1e293b;
      border: 1px solid #cbd5e1;
      font-weight: 600;
      font-size: 12px;
      padding: 9px 12px;
      border-radius: 8px;
      cursor: pointer;
    }
    .apps-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .app-chip {
      display: block;
      text-align: center;
      text-decoration: none;
      padding: 11px 10px;
      border-radius: 9px;
      border: 1px solid #cbd5e1;
      background: #ffffff;
      color: #0f172a;
      font-size: 13px;
      font-weight: 600;
    }
    .app-chip:hover { background: #eff6ff; border-color: #93c5fd; color: #1d4ed8; }
    .row-actions { display: flex; flex-wrap: wrap; gap: 8px; }
    .row-actions > * { flex: 1 1 140px; }
    .qr-box {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 10px;
      padding: 12px;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
    }
    .note {
      font-size: 12px;
      color: #475569;
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 10px;
      padding: 12px;
    }
    .note strong { color: #78350f; }
    .status-msg { font-size: 12px; color: #047857; font-weight: 600; min-height: 18px; text-align: center; }
    .footer-link {
      display: block;
      text-align: center;
      text-decoration: none;
      background: #0f172a;
      color: #ffffff;
      font-size: 13px;
      font-weight: 600;
      padding: 12px;
      border-radius: 10px;
    }
  </style>
</head>
<body>
  <main class="card">
    <header class="header">
      <div>
        <h1>${escapeHtml(input.merchantName)}</h1>
        <div class="amt">${escapeHtml(formattedAmount)}</div>
      </div>
      <div class="ord">${escapeHtml(input.orderId)}</div>
    </header>
    <div class="body">
      <div class="vpa-row">
        <div>
          <div class="vpa-label">Merchant UPI ID</div>
          <div class="vpa-value">${escapeHtml(input.vpa)}</div>
        </div>
        <button type="button" class="btn-secondary" id="copy-vpa-btn">Copy UPI ID</button>
      </div>

      <a class="btn-primary" id="primary-upi-btn" href="${escapeHtml(autoTargetHref)}">
        Open in UPI App (${escapeHtml(formattedAmount)})
      </a>

      <div>
        <div class="vpa-label" style="margin-bottom:8px;">Or choose your UPI app directly:</div>
        <div class="apps-grid">
          ${appButtonsHtml}
        </div>
      </div>

      <div class="row-actions">
        <a class="btn-secondary" href="${escapeHtml(launchers.standardUpiUri)}">Any UPI App (Standard)</a>
        <a class="btn-secondary" href="${escapeHtml(launchers.noAmountUpiUri)}">Open &amp; Enter Amount Manually</a>
        <button type="button" class="btn-secondary" id="copy-amt-btn">Copy ${escapeHtml(formattedAmount)}</button>
      </div>

      <div class="status-msg" id="status-msg" role="status"></div>

      ${qrBlock}

      <div class="note">
        <strong>If your UPI app shows &ldquo;Accessibility permission detected&rdquo;:</strong>
        Open phone <strong>Settings &rarr; Accessibility &rarr; Downloaded apps</strong> and turn OFF third-party automation/overlay apps, then tap <strong>Open in UPI App</strong> again (or save the QR above and scan from your UPI app&apos;s Gallery).
      </div>

      <a class="footer-link" href="${safeBackUrl}">I&apos;ve Paid &mdash; Return &amp; Auto-Verify</a>
    </div>
  </main>
  <script>
    (function () {
      var target = ${safeAutoTargetJson};
      var standard = ${safeStandardUpiJson};
      var vpa = ${safeVpaJson};
      var amt = ${safeAmountJson};
      var statusEl = document.getElementById('status-msg');
      var copyVpa = document.getElementById('copy-vpa-btn');
      var copyAmt = document.getElementById('copy-amt-btn');

      if (copyVpa) {
        copyVpa.addEventListener('click', function () {
          if (navigator.clipboard) navigator.clipboard.writeText(vpa);
          if (statusEl) statusEl.textContent = 'Merchant UPI ID copied: ' + vpa;
        });
      }
      if (copyAmt) {
        copyAmt.addEventListener('click', function () {
          if (navigator.clipboard) navigator.clipboard.writeText(amt);
          if (statusEl) statusEl.textContent = 'Exact amount copied: ' + amt;
        });
      }

      var isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent || '');
      if (isMobile) {
        // Trigger UPI app automatically on mobile top-level tab load; user can also tap the primary button directly
        window.setTimeout(function () {
          try {
            window.location.href = target || standard;
          } catch (_) {}
        }, 180);
      }
    })();
  </script>
</body>
</html>`;
}
