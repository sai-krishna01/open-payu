import { useEffect, useState } from 'react';
import { Ban, CheckCircle2, Plus, ShieldAlert, ShieldCheck, Smartphone, Trash2 } from 'lucide-react';
import {
  getPersonalBankHook,
  togglePersonalBankHook,
  type BankHookInfo,
} from '../lib/consoleApi';
import { formatCurrency } from '../lib/paymentEngine';
import { evaluateRisk } from '../lib/securityEngine';
import type { BannedDevice, MerchantConfig, PaymentMethod } from '../types/gateway';
import { formatShortDate, RiskDecisionText } from './StatusText';

interface SecurityShieldViewProps {
  config: MerchantConfig;
  currentFingerprint: string;
  bannedDevices: BannedDevice[];
  onSaveConfig: (next: MerchantConfig) => Promise<void>;
  onAddBannedDevice: (fingerprint: string, reason: string) => Promise<void>;
  onToggleBannedDevice: (device: BannedDevice) => Promise<void>;
  onDeleteBannedDevice: (deviceId: string) => Promise<void>;
}

export function SecurityShieldView({
  config,
  currentFingerprint,
  bannedDevices,
  onSaveConfig,
  onAddBannedDevice,
  onToggleBannedDevice,
  onDeleteBannedDevice,
}: SecurityShieldViewProps) {
  const [maxAmount, setMaxAmount] = useState(config.maxTransactionAmount);
  const [threeDsThreshold, setThreeDsThreshold] = useState(config.threeDsThreshold);
  const [velocityLimit, setVelocityLimit] = useState(config.velocityLimitPerMin);
  const [codMax, setCodMax] = useState(config.codMaxAmount);
  const [blockedBins, setBlockedBins] = useState<string[]>(config.blockedBins);
  const [newBin, setNewBin] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [saving, setSaving] = useState(false);

  // Ban device form
  const [banFp, setBanFp] = useState('');
  const [banReason, setBanReason] = useState('');
  const [banError, setBanError] = useState('');

  // Simulator state
  const [simAmount, setSimAmount] = useState(6000);
  const [simMethod, setSimMethod] = useState<PaymentMethod>('CARD');
  const [simBin, setSimBin] = useState('424242');
  const [simEmail, setSimEmail] = useState('buyer@company.com');
  const [simAttempts, setSimAttempts] = useState(1);
  const [simFp, setSimFp] = useState(currentFingerprint);

  // Mobile UPI & Accessibility safety forwarder state
  const [bankHook, setBankHook] = useState<BankHookInfo | null>(null);
  const [togglingForwarder, setTogglingForwarder] = useState(false);

  useEffect(() => {
    let active = true;
    void getPersonalBankHook().then((info) => {
      if (active && info) setBankHook(info);
    });
    return () => {
      active = false;
    };
  }, []);

  const activeBannedFps = bannedDevices.filter((d) => d.active).map((d) => d.fingerprint);
  const isCurrentDeviceBanned = activeBannedFps.includes(currentFingerprint);

  const simulation = evaluateRisk({
    amount: simAmount,
    method: simMethod,
    deviceFingerprint: simFp,
    bannedFingerprints: activeBannedFps,
    recentAttemptsFromDevice: simAttempts,
    velocityLimitPerMin: velocityLimit,
    maxTransactionAmount: maxAmount,
    threeDsThreshold,
    codMaxAmount: codMax,
    cardBin: simMethod === 'CARD' ? simBin : undefined,
    blockedBins,
    customerEmail: simEmail,
  });

  async function handleSaveRules(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveNotice('');
    try {
      await onSaveConfig({
        ...config,
        maxTransactionAmount: Math.max(1, Number(maxAmount) || 1),
        threeDsThreshold: Math.max(0, Number(threeDsThreshold) || 0),
        velocityLimitPerMin: Math.max(1, Number(velocityLimit) || 1),
        codMaxAmount: Math.max(0, Number(codMax) || 0),
        blockedBins,
        updatedAt: new Date().toISOString(),
      });
      setSaveNotice('Security rules updated and enforced on checkout.');
    } finally {
      setSaving(false);
    }
  }

  function handleAddBin() {
    const clean = newBin.replace(/\D/g, '').slice(0, 8);
    if (clean.length < 4) return;
    if (!blockedBins.includes(clean)) {
      setBlockedBins((prev) => [...prev, clean]);
    }
    setNewBin('');
  }

  async function handleBanSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBanError('');
    const fp = banFp.trim();
    const reason = banReason.trim();
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(fp)) {
      setBanError('Fingerprint must be 8-128 alphanumeric, underscore, or hyphen characters.');
      return;
    }
    if (reason.length < 2) {
      setBanError('Provide a short reason for blocking this device.');
      return;
    }
    await onAddBannedDevice(fp, reason);
    setBanFp('');
    setBanReason('');
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900 text-balance">
          Security & Fraud Shield
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Configure transaction limits, 3-D Secure thresholds, velocity rate limiting, BIN blocklists, and device fingerprint bans.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Risk Policy Editor */}
        <form
          onSubmit={handleSaveRules}
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Active Fraud & Velocity Policy</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Changes take effect immediately across all Hosted Checkout sessions.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="rule-max-amount" className="block text-xs font-medium text-slate-700 mb-1.5">
                Max Single Transaction ({config.currency})
              </label>
              <input
                id="rule-max-amount"
                type="number"
                min="1"
                max="10000000"
                value={maxAmount}
                onChange={(e) => setMaxAmount(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="rule-3ds-threshold" className="block text-xs font-medium text-slate-700 mb-1.5">
                3-D Secure Challenge Above ({config.currency})
              </label>
              <input
                id="rule-3ds-threshold"
                type="number"
                min="0"
                max="10000000"
                value={threeDsThreshold}
                onChange={(e) => setThreeDsThreshold(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="rule-velocity" className="block text-xs font-medium text-slate-700 mb-1.5">
                Velocity Limit (Attempts / Min / Device)
              </label>
              <input
                id="rule-velocity"
                type="number"
                min="1"
                max="500"
                value={velocityLimit}
                onChange={(e) => setVelocityLimit(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div>
              <label htmlFor="rule-cod-cap" className="block text-xs font-medium text-slate-700 mb-1.5">
                Cash on Delivery Cap ({config.currency})
              </label>
              <input
                id="rule-cod-cap"
                type="number"
                min="0"
                max="1000000"
                value={codMax}
                onChange={(e) => setCodMax(Number(e.target.value))}
                className="w-full h-9 px-3 text-sm font-mono tabular-nums border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          </div>

          {/* Blocked BIN List */}
          <div className="pt-2 space-y-3">
            <label htmlFor="add-bin-input" className="block text-xs font-medium text-slate-700">
              Blocked Card BIN Prefixes (4–8 digits)
            </label>
            <div className="flex gap-2">
              <input
                id="add-bin-input"
                type="text"
                inputMode="numeric"
                maxLength={8}
                value={newBin}
                onChange={(e) => setNewBin(e.target.value.replace(/\D/g, ''))}
                placeholder="e.g. 400000"
                className="flex-1 h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="button"
                onClick={handleAddBin}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                Add BIN
              </button>
            </div>

            {blockedBins.length === 0 ? (
              <p className="text-xs text-slate-500">No card BIN prefixes blocked.</p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {blockedBins.map((bin) => (
                  <div key={bin} className="px-3 py-2 flex items-center justify-between text-xs">
                    <span className="font-mono text-slate-900">BIN Prefix {bin}</span>
                    <button
                      type="button"
                      onClick={() => setBlockedBins((prev) => prev.filter((b) => b !== bin))}
                      aria-label={`Remove blocked BIN ${bin}`}
                      className="text-red-700 hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-4">
            <span className="text-xs text-emerald-700 font-medium">{saveNotice}</span>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              {saving ? 'Saving...' : 'Save Security Policy'}
            </button>
          </div>
        </form>

        {/* Live Pre-Flight Risk Simulator */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="pb-3 border-b border-slate-100">
            <h2 className="text-base font-semibold text-slate-900">Rule Decision Simulator</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Dry-run any transaction profile against your active policy.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="sim-amount" className="block text-xs font-medium text-slate-700 mb-1">
                Amount
              </label>
              <input
                id="sim-amount"
                type="number"
                value={simAmount}
                onChange={(e) => setSimAmount(Number(e.target.value))}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="sim-method" className="block text-xs font-medium text-slate-700 mb-1">
                Rail
              </label>
              <select
                id="sim-method"
                value={simMethod}
                onChange={(e) => setSimMethod(e.target.value as PaymentMethod)}
                className="w-full h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg"
              >
                <option value="CARD">Card</option>
                <option value="UPI">UPI QR</option>
                <option value="NETBANKING">NetBanking</option>
                <option value="WALLET">Wallet</option>
                <option value="COD">COD</option>
              </select>
            </div>

            <div>
              <label htmlFor="sim-bin" className="block text-xs font-medium text-slate-700 mb-1">
                Card BIN (6 digits)
              </label>
              <input
                id="sim-bin"
                type="text"
                value={simBin}
                onChange={(e) => setSimBin(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label htmlFor="sim-attempts" className="block text-xs font-medium text-slate-700 mb-1">
                Attempts / Min
              </label>
              <input
                id="sim-attempts"
                type="number"
                min="0"
                value={simAttempts}
                onChange={(e) => setSimAttempts(Number(e.target.value))}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3">
            <div>
              <label htmlFor="sim-email" className="block text-xs font-medium text-slate-700 mb-1">
                Customer Email
              </label>
              <input
                id="sim-email"
                type="email"
                value={simEmail}
                onChange={(e) => setSimEmail(e.target.value)}
                className="w-full h-9 px-3 text-xs border border-slate-200 rounded-lg"
              />
            </div>
            <div>
              <label htmlFor="sim-fp" className="block text-xs font-medium text-slate-700 mb-1">
                Device Fingerprint
              </label>
              <input
                id="sim-fp"
                type="text"
                value={simFp}
                onChange={(e) => setSimFp(e.target.value)}
                className="w-full h-9 px-3 text-xs font-mono border border-slate-200 rounded-lg"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-slate-600">Simulated Outcome</span>
              <div className="flex items-center gap-2 font-mono text-xs">
                <span className="tabular-nums font-semibold text-slate-900">
                  {simulation.score}/100
                </span>
                <span className="text-slate-300" aria-hidden="true">·</span>
                <RiskDecisionText decision={simulation.decision} />
              </div>
            </div>
            <p className="text-xs text-slate-500">
              For {formatCurrency(simAmount || 0, config.currency)} via {simMethod}:
            </p>
            <ul className="list-disc pl-4 text-xs text-slate-600 space-y-1">
              {simulation.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </div>
        </section>
      </div>

      {/* Mobile UPI & Android Accessibility Safety Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-start gap-2.5">
            <Smartphone className="w-5 h-5 text-blue-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Mobile UPI &amp; Android Accessibility Safety
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Control incoming phone/email alert forwarding and prevent UPI apps from showing &ldquo;Accessibility permission detected&rdquo; blocks.
              </p>
            </div>
          </div>

          {bankHook && (
            <button
              type="button"
              role="switch"
              aria-checked={bankHook.enabled}
              disabled={togglingForwarder}
              onClick={async () => {
                setTogglingForwarder(true);
                try {
                  const updated = await togglePersonalBankHook(!bankHook.enabled);
                  if (updated) setBankHook(updated);
                } finally {
                  setTogglingForwarder(false);
                }
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                bankHook.enabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
              }`}
            >
              <span>
                {togglingForwarder
                  ? 'Updating...'
                  : bankHook.enabled
                    ? 'Alert Forwarder: Enabled (Click to Disable)'
                    : 'Alert Forwarder: Disabled (Click to Enable)'}
              </span>
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-600 leading-relaxed">
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <p className="font-semibold text-slate-900 flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />
              Fixing &ldquo;Accessibility permission detected&rdquo; on Android
            </p>
            <p>
              PhonePe, Google Pay, and Paytm enforce an OS-level security check whenever any third-party app has <strong>Android Accessibility Service</strong> enabled. Web browsers cannot grant or disable Android Accessibility permissions directly for your safety.
            </p>
            <ol className="list-decimal pl-4 space-y-1 text-slate-700 pt-1">
              <li>
                Open Android <strong>Settings &rarr; Accessibility &rarr; Downloaded apps / Installed services</strong>.
              </li>
              <li>
                Disable Accessibility permission for third-party automation, forwarder, or screen-overlay apps.
              </li>
              <li>
                Return to checkout and tap <strong>Open in UPI App</strong> (or use <strong>Save QR &rarr; Scan from Gallery</strong>).
              </li>
            </ol>
          </div>

          <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
            <p className="font-semibold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
              Zero-Accessibility Auto-Verification Options
            </p>
            <p>
              AegisPay never requires Android Accessibility permission. To auto-verify real UPI payments without triggering UPI app warnings:
            </p>
            <ul className="list-disc pl-4 space-y-1 text-slate-700 pt-1">
              <li>
                <strong>Gmail / Bank Email Forwarder (Recommended):</strong> Forward bank credit alert emails from Gmail Apps Script — requires <strong>zero phone permissions</strong>.
              </li>
              <li>
                <strong>Notification Access Only:</strong> If using an Android notification forwarder, enable only <em>Notification Access</em> and keep <em>Accessibility Service OFF</em>.
              </li>
              <li>
                <strong>Pause Forwarding Anytime:</strong> Use the toggle above to disable external forwarding immediately and confirm orders manually or via Auto-Capture.
              </li>
            </ul>
          </div>
        </div>
      </section>

      {/* Device Fingerprinting & Ban Table */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Device Fingerprint Blocklist
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Your current browser fingerprint:{' '}
              <span className="font-mono font-medium text-slate-900">{currentFingerprint}</span>
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              const existing = bannedDevices.find((d) => d.fingerprint === currentFingerprint);
              if (existing) {
                void onToggleBannedDevice(existing);
              } else {
                void onAddBannedDevice(
                  currentFingerprint,
                  'Manual self-ban test from Security Console'
                );
              }
            }}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
              isCurrentDeviceBanned
                ? 'text-emerald-700 bg-white border-emerald-200 hover:bg-emerald-50'
                : 'text-red-700 bg-white border-red-200 hover:bg-red-50'
            }`}
          >
            {isCurrentDeviceBanned ? (
              <>
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                Unban Current Device
              </>
            ) : (
              <>
                <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                Ban Current Device (Test)
              </>
            )}
          </button>
        </div>

        {/* Add Fingerprint Form */}
        <form
          onSubmit={handleBanSubmit}
          className="px-6 py-4 bg-slate-50/70 border-b border-slate-200 flex flex-col sm:flex-row gap-3"
        >
          <label className="sr-only" htmlFor="ban-fp-input">
            Device Fingerprint to Ban
          </label>
          <input
            id="ban-fp-input"
            type="text"
            value={banFp}
            onChange={(e) => setBanFp(e.target.value)}
            placeholder="Fingerprint ID (e.g. fp_abc123456789)"
            className="sm:w-64 h-9 px-3 text-xs font-mono bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <label className="sr-only" htmlFor="ban-reason-input">
            Reason for ban
          </label>
          <input
            id="ban-reason-input"
            type="text"
            value={banReason}
            onChange={(e) => setBanReason(e.target.value)}
            placeholder="Reason (e.g. High-velocity card probing)"
            className="flex-1 h-9 px-3 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <button
            type="submit"
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            Block Fingerprint
          </button>
        </form>

        {banError && (
          <p role="alert" className="px-6 py-2 text-xs font-medium text-red-700 bg-red-50 border-b border-red-200">
            {banError}
          </p>
        )}

        {bannedDevices.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No banned device fingerprints yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-3 pl-6 pr-4">Fingerprint</th>
                  <th className="py-3 px-4">Reason</th>
                  <th className="py-3 px-4">Enforcement</th>
                  <th className="py-3 px-4">Added</th>
                  <th className="py-3 pl-4 pr-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {bannedDevices.map((dev) => (
                  <tr key={dev.id} className="hover:bg-slate-50/70">
                    <td className="py-3 pl-6 pr-4 font-mono text-xs font-medium text-slate-900">
                      {dev.fingerprint}
                      {dev.fingerprint === currentFingerprint && (
                        <span className="ml-2 font-sans text-slate-500">(This browser)</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{dev.reason}</td>
                    <td className="py-3 px-4 text-xs font-medium">
                      {dev.active ? (
                        <span className="inline-flex items-center gap-1.5 text-red-700">
                          <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                          Active Block
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          Suspended
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                      {formatShortDate(dev.createdAt)}
                    </td>
                    <td className="py-3 pl-4 pr-6 text-right">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => void onToggleBannedDevice(dev)}
                          className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                        >
                          {dev.active ? 'Suspend' : 'Re-enable'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteBannedDevice(dev.id)}
                          aria-label={`Delete banned device ${dev.fingerprint}`}
                          className="p-1 text-slate-400 hover:text-red-700"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
