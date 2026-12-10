import fs from 'node:fs';
import path from 'node:path';
import type { Currency } from '../types/gateway.ts';
import { isSafeHttpReturnUrl } from './paymentVerificationEngine.ts';

export interface PublicMerchantProfile {
  merchantName: string;
  merchantSupportEmail: string;
  accentColor: string;
  currency: Currency;
  merchantVpa: string;
  payoutAccountName: string;
  payoutBankName: string;
  payoutAccountNumber: string;
  payoutIfscOrSwift: string;
  webhookUrl: string;
  upiVerificationMode: 'MANUAL_REVIEW' | 'AUTO_CAPTURE';
  updatedAt: string;
}

export const DEFAULT_PUBLIC_MERCHANT_PROFILE: PublicMerchantProfile = {
  merchantName: 'AegisPay Commerce',
  merchantSupportEmail: 'payments@aegispay.example',
  accentColor: '#1D4ED8',
  currency: 'INR',
  merchantVpa: 'aegispay.merchant@okaxis',
  payoutAccountName: 'AegisPay Commerce Pvt Ltd',
  payoutBankName: 'HDFC Bank',
  payoutAccountNumber: '50200048291041',
  payoutIfscOrSwift: 'HDFC0000240',
  webhookUrl: '',
  upiVerificationMode: 'MANUAL_REVIEW',
  updatedAt: new Date(0).toISOString(),
};

const UPI_VPA_REGEX = /^[a-zA-Z0-9._-]{2,64}@[a-zA-Z0-9.-]{2,32}$/;

export function isValidUpiVpa(vpa: string): boolean {
  return UPI_VPA_REGEX.test(vpa.trim());
}

export interface SanitizedPublicCheckoutInput {
  orderId: string;
  amount: number;
  currency: Currency;
  description: string;
  merchantName: string;
  merchantSupportEmail: string;
  accentColor: string;
  merchantVpa: string;
  payoutAccountName: string;
  payoutBankName: string;
  payoutAccountNumber: string;
  payoutIfscOrSwift: string;
  customerName: string;
  customerEmail: string;
  returnUrl: string;
  webhookUrl: string;
  autoCaptureOnUtr: boolean;
  ttlMinutes: number;
}

/**
 * Validates and normalizes an unauthenticated zero-API-key checkout creation request.
 * Never accepts arbitrary caller-supplied webhook URLs to prevent outbound SSRF/request abuse.
 */
export function sanitizePublicCheckoutInput(
  rawBody: Record<string, unknown>,
  defaultProfile: PublicMerchantProfile
): { ok: true; data: SanitizedPublicCheckoutInput } | { ok: false; error: string } {
  const amount = Number(rawBody.amount);
  if (!Number.isFinite(amount) || amount < 1 || amount > 1_000_000) {
    return {
      ok: false,
      error: 'Valid positive amount between 1 and 1,000,000 is required.',
    };
  }

  const rawCurrency = typeof rawBody.currency === 'string' ? rawBody.currency.toUpperCase() : '';
  const currency: Currency =
    rawCurrency === 'USD' || rawCurrency === 'EUR' || rawCurrency === 'INR'
      ? rawCurrency
      : defaultProfile.currency;

  const rawUpi =
    typeof rawBody.upiId === 'string'
      ? rawBody.upiId.trim()
      : typeof rawBody.merchantVpa === 'string'
        ? rawBody.merchantVpa.trim()
        : '';

  if (rawUpi && !isValidUpiVpa(rawUpi)) {
    return {
      ok: false,
      error: 'upiId must be a valid UPI VPA handle (for example: yourbusiness@okaxis).',
    };
  }

  const usingCustomMerchant = Boolean(rawUpi && rawUpi.toLowerCase() !== defaultProfile.merchantVpa.toLowerCase());
  const merchantVpa = rawUpi || defaultProfile.merchantVpa;

  const rawReturnUrl = typeof rawBody.returnUrl === 'string' ? rawBody.returnUrl.trim() : '';
  if (rawReturnUrl && !isSafeHttpReturnUrl(rawReturnUrl)) {
    return {
      ok: false,
      error: 'returnUrl must start with http:// or https://.',
    };
  }

  const rawAccent = typeof rawBody.accentColor === 'string' ? rawBody.accentColor.trim() : '';
  const accentColor = /^#[0-9a-fA-F]{6}$/.test(rawAccent)
    ? rawAccent
    : defaultProfile.accentColor;

  const rawOrderId = typeof rawBody.orderId === 'string' ? rawBody.orderId.trim() : '';
  const rawDescription =
    typeof rawBody.description === 'string' && rawBody.description.trim()
      ? rawBody.description.trim().slice(0, 120)
      : 'Online Payment';

  const merchantName =
    typeof rawBody.merchantName === 'string' && rawBody.merchantName.trim()
      ? rawBody.merchantName.trim().slice(0, 80)
      : defaultProfile.merchantName;

  const payoutAccountName =
    typeof rawBody.payoutAccountName === 'string' && rawBody.payoutAccountName.trim()
      ? rawBody.payoutAccountName.trim().slice(0, 80)
      : usingCustomMerchant
        ? ''
        : defaultProfile.payoutAccountName;

  const payoutBankName =
    typeof rawBody.payoutBankName === 'string' && rawBody.payoutBankName.trim()
      ? rawBody.payoutBankName.trim().slice(0, 80)
      : usingCustomMerchant
        ? ''
        : defaultProfile.payoutBankName;

  const payoutAccountNumber =
    typeof rawBody.payoutAccountNumber === 'string' && rawBody.payoutAccountNumber.trim()
      ? rawBody.payoutAccountNumber.trim().slice(0, 40)
      : usingCustomMerchant
        ? ''
        : defaultProfile.payoutAccountNumber;

  const payoutIfscOrSwift =
    typeof rawBody.payoutIfscOrSwift === 'string' && rawBody.payoutIfscOrSwift.trim()
      ? rawBody.payoutIfscOrSwift.trim().slice(0, 24)
      : usingCustomMerchant
        ? ''
        : defaultProfile.payoutIfscOrSwift;

  const customerName =
    typeof rawBody.customerName === 'string' ? rawBody.customerName.trim().slice(0, 80) : '';
  const customerEmail =
    typeof rawBody.customerEmail === 'string' ? rawBody.customerEmail.trim().slice(0, 120) : '';

  const ttlMinutes = Math.max(5, Math.min(120, Number(rawBody.ttlMinutes) || 30));

  return {
    ok: true,
    data: {
      orderId: rawOrderId,
      amount: Math.round(amount * 100) / 100,
      currency,
      description: rawDescription,
      merchantName,
      merchantSupportEmail: usingCustomMerchant ? '' : defaultProfile.merchantSupportEmail,
      accentColor,
      merchantVpa,
      payoutAccountName,
      payoutBankName,
      payoutAccountNumber,
      payoutIfscOrSwift,
      customerName,
      customerEmail,
      returnUrl: rawReturnUrl,
      // Security: Never accept caller-supplied webhook URLs or auto-capture flags on public zero-key checkout creation
      webhookUrl: usingCustomMerchant ? '' : defaultProfile.webhookUrl,
      autoCaptureOnUtr: usingCustomMerchant
        ? false
        : defaultProfile.upiVerificationMode === 'AUTO_CAPTURE',
      ttlMinutes,
    },
  };
}

/**
 * Sliding-window per-client rate limiter to protect public zero-key checkout creation.
 */
export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();
  private readonly maxRequests: number;
  private readonly windowMs: number;

  constructor(maxRequests = 30, windowMs = 60_000) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
  }

  allow(clientKey: string, nowMs = Date.now()): { allowed: boolean; remaining: number } {
    const key = (clientKey || 'unknown').slice(0, 80);
    const cutoff = nowMs - this.windowMs;
    const recent = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      this.buckets.set(key, recent);
      return { allowed: false, remaining: 0 };
    }
    recent.push(nowMs);
    this.buckets.set(key, recent);
    // Bound map size in long-running self-hosted processes
    if (this.buckets.size > 2000) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey) this.buckets.delete(oldestKey);
    }
    return { allowed: true, remaining: Math.max(0, this.maxRequests - recent.length) };
  }
}

export class MerchantProfileStore {
  private profile: PublicMerchantProfile;
  private readonly persistPath: string | null;

  constructor(persistPath: string | null = null) {
    this.persistPath = persistPath;
    this.profile = { ...DEFAULT_PUBLIC_MERCHANT_PROFILE };
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    if (!this.persistPath) return;
    try {
      if (!fs.existsSync(this.persistPath)) return;
      const raw = fs.readFileSync(this.persistPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PublicMerchantProfile>;
      this.profile = {
        ...DEFAULT_PUBLIC_MERCHANT_PROFILE,
        ...parsed,
      };
    } catch {
      // Ignore corrupt profile file and keep defaults
    }
  }

  private saveToDisk(): void {
    if (!this.persistPath) return;
    try {
      const dir = path.dirname(this.persistPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.persistPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.profile, null, 2), 'utf8');
      fs.renameSync(tmp, this.persistPath);
    } catch {
      // Non-fatal persistence error
    }
  }

  getProfile(): PublicMerchantProfile {
    return { ...this.profile };
  }

  updateProfile(patch: Partial<PublicMerchantProfile>): PublicMerchantProfile {
    const next: PublicMerchantProfile = {
      ...this.profile,
      merchantName:
        typeof patch.merchantName === 'string' && patch.merchantName.trim()
          ? patch.merchantName.trim().slice(0, 80)
          : this.profile.merchantName,
      merchantSupportEmail:
        typeof patch.merchantSupportEmail === 'string'
          ? patch.merchantSupportEmail.trim().slice(0, 120)
          : this.profile.merchantSupportEmail,
      accentColor:
        typeof patch.accentColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.accentColor.trim())
          ? patch.accentColor.trim()
          : this.profile.accentColor,
      currency:
        patch.currency === 'USD' || patch.currency === 'EUR' || patch.currency === 'INR'
          ? patch.currency
          : this.profile.currency,
      merchantVpa:
        typeof patch.merchantVpa === 'string' && isValidUpiVpa(patch.merchantVpa)
          ? patch.merchantVpa.trim().slice(0, 100)
          : this.profile.merchantVpa,
      payoutAccountName:
        typeof patch.payoutAccountName === 'string'
          ? patch.payoutAccountName.trim().slice(0, 80)
          : this.profile.payoutAccountName,
      payoutBankName:
        typeof patch.payoutBankName === 'string'
          ? patch.payoutBankName.trim().slice(0, 80)
          : this.profile.payoutBankName,
      payoutAccountNumber:
        typeof patch.payoutAccountNumber === 'string'
          ? patch.payoutAccountNumber.trim().slice(0, 40)
          : this.profile.payoutAccountNumber,
      payoutIfscOrSwift:
        typeof patch.payoutIfscOrSwift === 'string'
          ? patch.payoutIfscOrSwift.trim().slice(0, 24)
          : this.profile.payoutIfscOrSwift,
      webhookUrl:
        typeof patch.webhookUrl === 'string'
          ? patch.webhookUrl.trim().slice(0, 240)
          : this.profile.webhookUrl,
      upiVerificationMode:
        patch.upiVerificationMode === 'AUTO_CAPTURE' ||
        patch.upiVerificationMode === 'MANUAL_REVIEW'
          ? patch.upiVerificationMode
          : this.profile.upiVerificationMode,
      updatedAt: new Date().toISOString(),
    };
    this.profile = next;
    this.saveToDisk();
    return { ...this.profile };
  }
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Generates a real, zero-API-key standalone HTML demo storefront served at /demo-store.html.
 * Demonstrates integrating AegisPay into any plain website with zero API keys and zero backend.
 */
export function buildDemoStoreHtml(profile: PublicMerchantProfile): string {
  const brand = escapeHtml(profile.merchantName);
  const accent = /^#[0-9a-fA-F]{6}$/.test(profile.accentColor) ? profile.accentColor : '#1D4ED8';
  const vpa = escapeHtml(profile.merchantVpa);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${brand} — Zero-Key Website Integration Demo</title>
    <style>
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        background: #f8fafc;
        color: #0f172a;
        line-height: 1.5;
      }
      header {
        background: #ffffff;
        border-bottom: 1px solid #e2e8f0;
        padding: 16px 24px;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .brand { font-weight: 700; font-size: 16px; }
      .back-link {
        font-size: 13px;
        color: #475569;
        text-decoration: none;
        border: 1px solid #cbd5e1;
        padding: 6px 12px;
        border-radius: 8px;
      }
      .back-link:hover { background: #f1f5f9; color: #0f172a; }
      main {
        max-width: 960px;
        margin: 0 auto;
        padding: 36px 20px 64px;
      }
      .hero { margin-bottom: 28px; }
      .hero h1 { font-size: 28px; margin: 0 0 8px; letter-spacing: -0.02em; }
      .hero p { margin: 0; color: #475569; font-size: 15px; max-width: 680px; }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
        gap: 20px;
      }
      .card {
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 14px;
        padding: 24px;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        gap: 18px;
      }
      .card h2 { font-size: 17px; margin: 0 0 6px; }
      .card p { font-size: 13px; color: #475569; margin: 0; }
      .price {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 26px;
        font-weight: 700;
        color: #0f172a;
      }
      .btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 100%;
        padding: 11px 16px;
        font-size: 14px;
        font-weight: 600;
        color: #ffffff;
        background: ${accent};
        border: none;
        border-radius: 8px;
        cursor: pointer;
      }
      .btn:hover { opacity: 0.92; }
      .btn-dark { background: #0f172a; }
      .cart-bar {
        margin-top: 24px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 14px;
        padding: 18px 20px;
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
      }
      .cart-summary { font-size: 13px; color: #334155; }
      .cart-summary strong { color: #0f172a; font-size: 15px; }
      .receipt-box {
        margin-top: 20px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 12px;
        padding: 18px 20px;
        font-size: 13px;
        color: #334155;
      }
      .btn-inline { width: auto; padding: 10px 18px; }
      code {
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        background: #f1f5f9;
        padding: 2px 6px;
        border-radius: 4px;
        font-size: 12px;
      }
    </style>
  </head>
  <body>
    <header>
      <div class="brand">${brand} · Live Zero-Key Shopping Demo</div>
      <a class="back-link" href="/">Back to Merchant Console</a>
    </header>
    <main>
      <div class="hero">
        <h1>Shopping Storefront — Zero API Keys Required</h1>
        <p>
          This standalone HTML shopping site loads only <code>&lt;script src="/sdk/aegispay.js"&gt;</code>.
          Zero API keys, zero secret tokens, and zero backend code are exposed in the browser. Payments settle directly to <code>${vpa}</code> and auto-complete as soon as verification finishes.
        </p>
      </div>

      <div class="grid">
        <section class="card">
          <div>
            <h2>Minimalist Desk Lamp (HTML Button)</h2>
            <p>Zero JS buy button — uses <code>data-aegispay-amount="299"</code> directly in HTML.</p>
          </div>
          <div class="price">₹299.00</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button
              type="button"
              class="btn"
              style="flex:1;"
              data-aegispay-amount="299"
              data-aegispay-currency="INR"
              data-aegispay-description="Minimalist Desk Lamp"
            >
              Buy Now ₹299
            </button>
            <button type="button" class="btn btn-dark" style="width:auto;" onclick="addToCart('Minimalist Desk Lamp', 299)">
              + Cart
            </button>
          </div>
        </section>

        <section class="card">
          <div>
            <h2>Mechanical Keyboard (1-Line JS SDK)</h2>
            <p>Calls <code>AegisPay.pay({ amount: 1499, description })</code> with live <code>onSuccess</code> receipt callback.</p>
          </div>
          <div class="price">₹1,499.00</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" id="js-pay-btn" class="btn btn-dark" style="flex:1;">
              Buy Now ₹1,499
            </button>
            <button type="button" class="btn" style="width:auto;" onclick="addToCart('Mechanical Keyboard', 1499)">
              + Cart
            </button>
          </div>
        </section>

        <section class="card">
          <div>
            <h2>USB-C Hub Pro (Direct Link / Mobile)</h2>
            <p>Works in plain links, WhatsApp invoices, Android Custom Tabs, and iOS/Flutter WebViews.</p>
          </div>
          <div class="price">₹799.00</div>
          <a
            class="btn"
            style="text-decoration:none;"
            href="/?checkout=1&amount=799&currency=INR&desc=USB-C+Hub+Pro"
          >
            Open Direct Checkout Link
          </a>
        </section>
      </div>

      <section class="cart-bar" aria-label="Shopping cart checkout">
        <div class="cart-summary" id="cart-summary">
          <strong>Shopping Cart:</strong> 0 items · ₹0.00 (Add products above to test multi-item cart checkout)
        </div>
        <button type="button" id="cart-checkout-btn" class="btn btn-inline" disabled>
          Checkout Cart with AegisPay
        </button>
      </section>

      <div id="receipt-status" class="receipt-box">
        <strong>Checkout Event Log:</strong> Click any Buy Now button or add items to cart to open a real server-verified checkout session with zero API keys.
      </div>
    </main>

    <!-- Single drop-in open-source script: ZERO API keys needed -->
    <script src="/sdk/aegispay.js"></script>
    <script>
      var statusEl = document.getElementById('receipt-status');
      var cartSummaryEl = document.getElementById('cart-summary');
      var cartBtn = document.getElementById('cart-checkout-btn');
      var cartItems = [];

      function renderCart() {
        var total = cartItems.reduce(function (sum, item) { return sum + item.price; }, 0);
        if (cartItems.length === 0) {
          cartSummaryEl.textContent = 'Shopping Cart: 0 items · ₹0.00 (Add products above to test multi-item cart checkout)';
          cartBtn.disabled = true;
          return;
        }
        cartSummaryEl.textContent =
          'Shopping Cart: ' + cartItems.length + ' item(s) · ₹' + total.toFixed(2);
        cartBtn.disabled = false;
      }

      window.addToCart = function (name, price) {
        cartItems.push({ name: name, price: price, quantity: 1 });
        renderCart();
      };

      cartBtn.addEventListener('click', function () {
        if (cartItems.length === 0) return;
        AegisPay.pay({
          items: cartItems,
          currency: 'INR',
          onSuccess: function (receipt) {
            cartItems = [];
            renderCart();
            statusEl.textContent =
              'Cart Order Confirmed! Order ' +
              (receipt.orderId || '') +
              ' · Bank UTR: ' +
              (receipt.utr || 'Verified');
          }
        });
      });

      document.getElementById('js-pay-btn').addEventListener('click', function () {
        AegisPay.pay({
          amount: 1499,
          currency: 'INR',
          description: 'Mechanical Keyboard',
          onSuccess: function (receipt) {
            statusEl.textContent =
              'Verified Payment Confirmed! Order ' +
              (receipt.orderId || '') +
              ' · Bank UTR: ' +
              (receipt.utr || 'Confirmed');
          },
          onClose: function () {
            if (statusEl.textContent.indexOf('Confirmed') === -1) {
              statusEl.textContent = 'Checkout modal closed. Ready for next payment.';
            }
          }
        });
      });
    </script>
  </body>
</html>`;
}
