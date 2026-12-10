import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { RuntimeVault } from './runtimeVault';

function createTempVaultPath(): { dir: string; filePath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegispay-vault-'));
  return { dir, filePath: path.join(dir, 'runtime-vault.json') };
}

test('RuntimeVault generates and persists stable signing key and bank hook ID across reloads without env vars', () => {
  const { dir, filePath } = createTempVaultPath();
  try {
    const first = new RuntimeVault(filePath);
    const signingSecret1 = first.getSigningSecret();
    const hookId1 = first.getBankHookId();

    assert.ok(signingSecret1.length >= 64);
    assert.match(hookId1, /^hook_[0-9a-f]{32}$/);
    assert.equal(first.getBankHookPath(), `/api/v1/bank-alerts/hook/${hookId1}`);
    assert.equal(first.isValidBankHookId(hookId1), true);
    assert.equal(first.isValidBankHookId('hook_00000000000000000000000000000000'), false);

    // Reload from disk to simulate server restart
    const reloaded = new RuntimeVault(filePath);
    assert.equal(reloaded.getSigningSecret(), signingSecret1);
    assert.equal(reloaded.getBankHookId(), hookId1);
    assert.equal(reloaded.isValidBankHookId(hookId1), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RuntimeVault rotates personal bank hook ID and immediately invalidates the previous hook ID', () => {
  const { dir, filePath } = createTempVaultPath();
  try {
    const vault = new RuntimeVault(filePath);
    const oldHook = vault.getBankHookId();
    const newHook = vault.rotateBankHookId();

    assert.notEqual(newHook, oldHook);
    assert.match(newHook, /^hook_[0-9a-f]{32}$/);
    assert.equal(vault.isValidBankHookId(oldHook), false);
    assert.equal(vault.isValidBankHookId(newHook), true);

    const reloaded = new RuntimeVault(filePath);
    assert.equal(reloaded.isValidBankHookId(oldHook), false);
    assert.equal(reloaded.isValidBankHookId(newHook), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('RuntimeVault persists bankHookEnabled enable/disable toggle across reloads', () => {
  const { dir, filePath } = createTempVaultPath();
  try {
    const vault = new RuntimeVault(filePath);
    assert.equal(vault.isBankHookEnabled(), true);

    assert.equal(vault.setBankHookEnabled(false), false);
    assert.equal(vault.isBankHookEnabled(), false);

    const reloadedDisabled = new RuntimeVault(filePath);
    assert.equal(reloadedDisabled.isBankHookEnabled(), false);

    assert.equal(reloadedDisabled.setBankHookEnabled(true), true);
    const reloadedEnabled = new RuntimeVault(filePath);
    assert.equal(reloadedEnabled.isBankHookEnabled(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

