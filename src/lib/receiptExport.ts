import { formatCurrency } from './paymentEngine';
import type { Currency } from '../types/gateway';

export interface PrintableReceiptData {
  receiptId: string;
  confirmationId: string;
  orderId: string;
  sessionId?: string;
  amount: number;
  currency: Currency;
  description?: string;
  merchantName: string;
  merchantVpa?: string;
  merchantSupportEmail?: string;
  customerName?: string;
  customerEmail?: string;
  methodLabel: string;
  utr: string;
  verificationSource: string;
  confirmedAt: string;
  confirmationProof?: string;
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildDownloadableReceiptHtml(data: PrintableReceiptData): string {
  const formattedAmount = formatCurrency(data.amount, data.currency);
  const formattedTime = data.confirmedAt
    ? new Date(data.confirmedAt).toLocaleString('en-US', {
        dateStyle: 'medium',
        timeStyle: 'medium',
      })
    : new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' });

  const rows: [string, string][] = [
    ['Receipt Number', data.receiptId],
    ['Gateway Confirmation ID', data.confirmationId],
    ['Order Reference', data.orderId],
    ['Payment Method', data.methodLabel],
    ['Bank UTR / Auth Ref', data.utr || 'Confirmed'],
    ['Verification Source', data.verificationSource],
    ['Confirmed At', formattedTime],
  ];

  if (data.description) rows.push(['Description', data.description]);
  if (data.customerName) rows.push(['Customer', data.customerName]);
  if (data.customerEmail) rows.push(['Receipt Email', data.customerEmail]);
  if (data.merchantVpa) rows.push(['Merchant UPI ID', data.merchantVpa]);
  if (data.sessionId) rows.push(['Gateway Session', data.sessionId]);
  if (data.confirmationProof) rows.push(['Gateway Verification Digest', data.confirmationProof]);

  const rowsHtml = rows
    .map(
      ([label, val]) =>
        `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(val)}</td></tr>`
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Payment Receipt ${escapeHtml(data.receiptId)} — ${escapeHtml(data.merchantName)}</title>
    <style>
      body { margin: 0; padding: 32px 16px; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
      .card { max-width: 640px; margin: 0 auto; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; }
      .header { background: #0f172a; color: #ffffff; padding: 24px; display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
      .merchant { font-size: 13px; opacity: 0.8; margin: 0; }
      .amount { font-size: 28px; font-weight: 700; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin: 4px 0 0; }
      .badge { font-size: 12px; font-weight: 600; color: #a7f3d0; font-family: ui-monospace, monospace; text-align: right; }
      .content { padding: 24px; }
      table { width: 100%; border-collapse: collapse; font-size: 13px; }
      th { text-align: left; color: #64748b; font-weight: 500; padding: 10px 8px 10px 0; border-bottom: 1px solid #f1f5f9; width: 40%; vertical-align: top; }
      td { text-align: right; color: #0f172a; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; padding: 10px 0 10px 8px; border-bottom: 1px solid #f1f5f9; word-break: break-all; }
      .footer { padding: 16px 24px; background: #f8fafc; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b; display: flex; justify-content: space-between; gap: 12px; }
    </style>
  </head>
  <body>
    <article class="card">
      <header class="header">
        <div>
          <p class="merchant">${escapeHtml(data.merchantName)}</p>
          <p class="amount">${escapeHtml(formattedAmount)}</p>
        </div>
        <div class="badge">PAYMENT CONFIRMED<br/>${escapeHtml(data.receiptId)}</div>
      </header>
      <div class="content">
        <table>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>
      <footer class="footer">
        <span>Official Gateway Confirmation Receipt</span>
        <span>${escapeHtml(data.merchantSupportEmail || data.merchantName)}</span>
      </footer>
    </article>
  </body>
</html>`;
}

export function downloadPaymentReceipt(data: PrintableReceiptData): void {
  const html = buildDownloadableReceiptHtml(data);
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const safeFile = `${data.receiptId || data.orderId || 'receipt'}`
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 48);
  anchor.href = url;
  anchor.download = `AegisPay-Receipt-${safeFile}.html`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
