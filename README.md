# AegisPay Gateway — Open-Source Zero-Fee Payment Gateway (MIT)

AegisPay is a self-hostable, open-source payment gateway built for **Direct UPI QR**, **Direct Bank Transfers (IMPS / NEFT / Wire)**, **Real Bank Credit SMS/Email Auto-Verification**, **Zero-API-Key Website & Mobile App Integration**, **Card Tokenization + 3-D Secure 2.0**, **Fraud & Risk Shield**, and **HMAC-SHA256 Signed Webhooks**.

---

## Features

### Real Direct Settlement & Verification (0% Gateway Fees)
- **Direct UPI QR & Mobile Deep Links**: Generates genuine ISO/IEC 18004 scannable UPI QR codes and 1-tap `upi://pay?...` links that settle funds straight into your own bank account.
- **Direct Bank Transfers (IMPS / NEFT / Wire / IBAN)**: Displays your bank account holder name, account number, and IFSC/SWIFT with 1-click copy buttons.
- **Tamper-Proof Server Checkout Sessions**: Locks order amount, currency, and destination UPI/bank details on the backend (`data/gateway-sessions.json`) so buyers cannot alter prices in the browser.
- **Anti-Replay UTR Vault**: Every submitted 12-to-22-character Bank UTR / RRN reference is uniquely indexed on the server—duplicate or reused UTRs are automatically blocked.
- **2-Way Real Bank Credit Auto-Verification**: Forward real incoming bank credit SMS or email alerts (HDFC, SBI, ICICI, Axis, Kotak, GPay/PhonePe Business, IMPS, NEFT) to `POST /api/v1/bank-alerts/ingest`. When both the **UTR** and **exact amount** match a session (regardless of whether the SMS arrives before or after the buyer submits the UTR), the order auto-confirms and notifies the checkout page in real time. Debit alerts are automatically ignored.
- **1-Click Manual Merchant Approval**: Confirm or reject pending payments from either **Receive Money** or **Transactions**, instantly updating the customer's checkout page and firing signed webhooks.

### Zero-API-Key Universal Integration
- **No API Keys or Backend Required**: Drop `<script src="/sdk/aegispay.js"></script>` into any plain HTML site, WordPress/Webflow/Wix/Shopify store, React/Next.js/Vue app, or mobile WebView and accept payments immediately.
- **Zero-JS HTML Buttons**: Add `data-aegispay-amount="499"` to any `<button>` and it automatically launches a verified checkout modal.
- **1-Line JavaScript Launcher**: Call `AegisPay.pay({ amount, description, onSuccess })` directly from frontend code.
- **Direct Payment URLs & Inline Iframes**: Share `/?checkout=1&amount=499&currency=INR&desc=Pro+Plan` in WhatsApp, email invoices, or embed inline with `&embed=1`.
- **Built-In Live Demo Storefront**: Visit `/demo-store.html` to test a real plain-HTML external storefront using zero API keys.

### Multi-Rail Hosted Checkout & Security Shield
- **Multi-Method Checkout**: Supports Cards (PCI-safe server-side masked PAN tokenization + Luhn/BIN detection), Dynamic UPI QR, Direct Bank Transfer / NetBanking, Digital Wallets, and Cash on Delivery (COD).
- **3-D Secure 2.0 OTP Challenge**: Configurable amount threshold triggers server-verified 6-digit OTP authentication with attempt locking.
- **Fraud & Risk Shield**: Configurable transaction ceilings, per-device velocity limits, blocked card BIN lists, COD amount caps, and device fingerprint blocklists.
- **Signed Outbound Webhooks**: Outbound `payment.confirmed` and `payment.rejected` webhooks are validated against private/local network addresses and signed with timing-safe **HMAC-SHA256** (`X-AegisPay-Signature` + `X-AegisPay-Timestamp`).
- **Optional Firebase Cloud Sync**: Sign in with Google in the Merchant Console to persist branding, fraud rules, transactions, and webhook logs to Firestore.

---

## Setup Guide

### 1. Prerequisites
- **Node.js 20+** and **npm 9+**

### 2. Clone & Install
```bash
git clone <your-repo-url> aegispay-gateway
cd aegispay-gateway
npm install
```

### 3. Configure Environment Variables
Copy the example environment file:
```bash
cp .env.example .env
```

All variables below are optional for local development, and recommended before deploying publicly:

| Variable | Required? | Purpose |
| --- | --- | --- |
| `PORT` | Optional (default `3000`) | HTTP port for the Express + Vite server |
| `APP_URL` | Optional | Public base URL (used as fallback when reverse-proxy headers are absent) |
| `GATEWAY_API_KEY` | Recommended for prod | Protects authenticated backend session creation (`POST /api/v1/sessions`) and manual confirm/reject routes |
| `GATEWAY_WEBHOOK_SECRET` | Recommended for prod | Secret key (16+ chars) used to sign outbound `X-AegisPay-Signature` HMAC-SHA256 webhooks |
| `BANK_BRIDGE_SECRET` | Recommended for prod | Secret header (`X-AegisPay-Bridge-Secret`) used by your phone SMS/email forwarder to call `POST /api/v1/bank-alerts/ingest` |
| `STRIPE_SECRET_KEY` | Optional | Required only if enabling live Stripe card settlement |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | Optional | Required only if enabling live Razorpay card settlement |

### 4. Run Locally (Development)
```bash
npm run dev
```
Open `http://localhost:3000` in your browser.

### 5. Build & Run in Production (Self-Host Anywhere)
```bash
npm run build
NODE_ENV=production npm start
```
The server serves the compiled React frontend, `/sdk/aegispay.js`, `/demo-store.html`, and all `/api/*` endpoints from a single Node.js process on port `3000`. Server sessions and your default payout profile persist atomically under `data/`.

---

## Merchant Usage Guide

### Step 1: Configure Your Real Receiving Account
1. Open the **Receive Money** tab.
2. Enter your real **UPI ID / VPA** (e.g., `yourbusiness@okhdfcbank`) and **Bank Account** details (Account Holder, Bank Name, Account Number, IFSC/SWIFT).
3. Keep **Bank UTR Verification Mode** set to **Real Bank Verification (SMS Auto-Match + Manual)** for production, then click **Save Receiving Details**.
4. Scan the **Live ₹1 UPI Self-Test QR** with your phone to verify your bank receives transfers properly.

### Step 2: Collect Payments
Choose whichever method fits your workflow:
- **Verified Payment Links**: Create a server-locked invoice link in **Receive Money -> Create Verified Payment Link** and share the URL or pre-formatted WhatsApp message.
- **Any Website or Mobile App (Zero API Keys)**: Open **Developers** to customize and copy an HTML button, JS/React snippet, Direct Link, Inline Iframe, or Mobile App snippet.

### Step 3: Real Payment Confirmation & Auto-Verification
When a customer pays via UPI or Bank Transfer and submits their 12-digit Bank UTR:
- **Automatic Confirmation (Recommended)**: Install any Android SMS Forwarder, Tasker, or MacroDroid app on the phone receiving your bank credit SMS alerts (or use a Gmail Apps Script for bank credit emails) and configure an HTTP POST rule:
  - **URL**: `https://your-gateway-host/api/v1/bank-alerts/ingest`
  - **Header**: `X-AegisPay-Bridge-Secret: <YOUR_BANK_BRIDGE_SECRET>`
  - **JSON Body**: `{ "rawText": "%SMS_BODY%" }`
  - As soon as your bank SMS arrives matching the exact amount and 12-digit UTR, AegisPay confirms the order automatically, updates the customer's checkout screen within seconds, syncs to **Transactions** & **Overview**, and fires your signed webhook.
- **Manual 1-Click Confirmation**: Check your bank app, then click **Confirm** (or **Reject**) next to the pending order in **Receive Money -> Live Verified Payment Sessions** or **Transactions**.

---

## Integrating Into Any Website or App (Zero API Keys)

No API keys, no secret tokens, and no custom backend code are required.

### Option A: Zero-Code HTML Button (Plain HTML, WordPress, Webflow, Wix, Shopify)
```html
<script src="https://your-gateway-host/sdk/aegispay.js"></script>

<button
  type="button"
  data-aegispay-amount="499"
  data-aegispay-currency="INR"
  data-aegispay-description="Pro Plan Access"
>
  Pay ₹499 Now
</button>
```

### Option B: 1-Line JavaScript / React / Next.js / Vue
```html
<script src="https://your-gateway-host/sdk/aegispay.js"></script>
<script>
  async function checkout() {
    await window.AegisPay.pay({
      amount: 1499,
      currency: 'INR',
      description: 'Pro Subscription',
      onSuccess: (receipt) => {
        console.log('Verified payment!', receipt.orderId, receipt.utr);
      }
    });
  }
</script>
```

### Option C: Direct Checkout URL or Inline Iframe
- **Direct Link**: `https://your-gateway-host/?checkout=1&amount=499&currency=INR&desc=Pro+Plan`
- **Inline Iframe**:
  ```html
  <iframe
    src="https://your-gateway-host/?checkout=1&amount=499&currency=INR&desc=Pro+Plan&embed=1"
    style="width: 100%; max-width: 520px; height: 680px; border: 1px solid #e2e8f0; border-radius: 12px;"
    allow="clipboard-write"
  ></iframe>
  ```

### Option D: Mobile Apps (Flutter, React Native, Android, iOS)
```js
// 1. Start a server-verified session with zero API keys
const res = await fetch('https://your-gateway-host/api/v1/public/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ amount: 499, currency: 'INR', description: 'Pro Plan' })
});
const session = await res.json();

// 2. Open session.checkoutUrl in WebView / Custom Tabs, or launch session.upiUri directly

// 3. Poll verification status until status === 'CONFIRMED'
const statusRes = await fetch(`https://your-gateway-host/api/v1/sessions/${session.id}`);
const latest = await statusRes.json();
```

---

## Optional Backend REST API & Webhook Verification

For server-to-server workflows where you want custom per-order webhooks:

```bash
# Create an authenticated server checkout session
curl -X POST https://your-gateway-host/api/v1/sessions \
  -H "Authorization: Bearer $GATEWAY_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "orderId": "ORD_1001",
    "amount": 1499,
    "currency": "INR",
    "description": "Pro Plan Subscription",
    "merchantVpa": "yourbusiness@okhdfcbank",
    "webhookUrl": "https://api.yourstore.com/webhooks/aegispay",
    "returnUrl": "https://yourstore.com/thank-you"
  }'
```

Verify outbound `payment.confirmed` / `payment.rejected` webhooks using `X-AegisPay-Signature` and `X-AegisPay-Timestamp`:

```js
import crypto from 'node:crypto';

export function verifyAegisWebhook(rawBody, timestamp, headerSig, secret) {
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(headerSig), Buffer.from(expected));
}
```

---

## Testing & Sandbox Guide

### Interactive In-App Testing
1. **Developers End-to-End Workbench**: Open **Developers -> Test End-to-End Payment** to run a live side-by-side test. Submit the provided sample 12-digit UTR in the left buyer checkout, then click **Send Matching Bank SMS** on the right to watch the checkout auto-confirm and fire the `onSuccess` SDK callback in real time.
2. **Hosted Checkout Test Payments**: Open **Hosted Checkout** and use the quick presets:
   - **Instant Card**: `₹1,200` with Visa test card `4242 4242 4242 4242` (captures immediately).
   - **Card + 3DS**: `₹4,999` with Visa `4242 4242 4242 4242` -> triggers 3-D Secure OTP (`123456`).
   - **UPI QR**: Click **Fill Sample UTR**, submit, then click **Simulate Matching Bank SMS** to test live server UTR anti-replay and auto-confirmation.
   - **Fraud Block**: Blocked BIN `4000 0012 3456 7899` -> immediately blocked by Fraud Shield.
3. **Standalone Plain-HTML Demo Store**: Open `/demo-store.html` to test zero-JS HTML buttons, `AegisPay.pay()`, and direct links outside the console.

### Automated Unit Tests
Run the full unit test suite (card validation, fraud rules, HMAC crypto, bank SMS parsing, anti-replay UTR locking, zero-key public checkout sanitizer, and ledger sync):

```bash
npx tsx --test src/lib/*.test.ts src/server/*.test.ts firestore.rules.test.ts
```

---

## License

Released under the [MIT License](./LICENSE).
