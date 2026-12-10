import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConsoleStateStore } from './consoleStateStore';

function createTempStorePath(): { dir: string; filePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegispay-state-'));
  return { dir, filePath: path.join(dir, 'gateway-state.json') };
}

test('ConsoleStateStore persists config, transactions, banned devices, and webhooks across restarts without Firebase', () => {
  const { dir, filePath } = createTempStorePath();
  try {
    const store = new ConsoleStateStore(filePath);
    const initial = store.getState();
    assert.ok(initial.config.brandName.length > 0);
    assert.ok(initial.transactions.length > 0);

    const savedCfg = store.saveConfig({
      ...initial.config,
      brandName: 'ZeroKey Storefront',
      upiVpa: 'zerokey.store@okaxis',
      accentColor: '#047857',
      maxTransactionAmount: 250000,
    });
    assert.equal(savedCfg.brandName, 'ZeroKey Storefront');
    assert.equal(savedCfg.upiVpa, 'zerokey.store@okaxis');

    store.upsertTransaction({
      ...initial.transactions[0],
      id: 'tx_persist_test',
      orderId: 'ORD_PERSIST_1',
      amount: 1850,
      status: 'CAPTURED',
    });

    store.setBannedDevices([
      {
        id: 'ban_custom_1',
        ownerId: 'self_hosted_merchant',
        fingerprint: 'fp_blocked999',
        reason: 'Test block',
        active: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ]);

    store.addWebhook({
      id: 'whd_persist_1',
      ownerId: 'self_hosted_merchant',
      transactionId: 'tx_persist_test',
      event: 'payment.captured',
      endpoint: 'https://hooks.example.com/pay',
      signature: 'sha256=abcdef123456',
      status: 'SIMULATED',
      httpCode: 200,
      payloadSummary: '{"orderId":"ORD_PERSIST_1"}',
      createdAt: new Date().toISOString(),
    });

    // Reload from disk
    const reloaded = new ConsoleStateStore(filePath);
    const state = reloaded.getState();
    assert.equal(state.config.brandName, 'ZeroKey Storefront');
    assert.equal(state.config.upiVpa, 'zerokey.store@okaxis');
    assert.equal(state.config.accentColor, '#047857');
    assert.equal(state.config.maxTransactionAmount, 250000);
    assert.equal(state.transactions[0].id, 'tx_persist_test');
    assert.equal(state.bannedDevices.length, 1);
    assert.equal(state.bannedDevices[0].fingerprint, 'fp_blocked999');
    assert.equal(state.webhooks[0].id, 'whd_persist_1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
