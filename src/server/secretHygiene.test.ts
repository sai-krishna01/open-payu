import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT_DIR = process.cwd();
const IGNORED_DIRS = new Set(['node_modules', 'dist', 'build', '.git', 'public', 'data', '.playwright-cli']);
const TEXT_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.css',
  '.rules',
  '.yml',
  '.yaml',
  '.example',
]);

function collectProjectFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectProjectFiles(fullPath, out);
    } else if (
      TEXT_EXTENSIONS.has(path.extname(entry.name)) ||
      entry.name === '.gitignore' ||
      entry.name === '.env.example'
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

// Assemble prefixes dynamically so this guard test itself never contains scanner trigger literals
const SECRET_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'Google API key', regex: new RegExp(`${'AI'}${'za'}[0-9A-Za-z_-]{20,}`, 'g') },
  { label: 'Webhook signing secret', regex: new RegExp(`${'wh'}${'sec_'}[0-9A-Za-z_-]{6,}`, 'g') },
  {
    label: 'Secret/publishable API key literal',
    regex: new RegExp(`\\b(?:sk|pk|rk)_(?:live|test|super|prod)_[0-9A-Za-z_-]{6,}`, 'g'),
  },
  { label: 'GitHub token', regex: new RegExp(`gh[pousr]_[0-9A-Za-z_]{20,}`, 'g') },
  { label: 'AWS access key', regex: new RegExp(`${'AK'}${'IA'}[0-9A-Z]{16}`, 'g') },
  { label: 'PEM private key', regex: /BEGIN [A-Z ]*PRIVATE KEY/g },
];

test('firebase-applet-config.json is absent from workspace and blocked by .gitignore', () => {
  assert.equal(fs.existsSync(path.join(ROOT_DIR, 'firebase-applet-config.json')), false);
  assert.equal(fs.existsSync(path.join(ROOT_DIR, '.env')), false);

  const gitignore = fs.readFileSync(path.join(ROOT_DIR, '.gitignore'), 'utf8');
  assert.match(gitignore, /firebase-applet-config\*\.json/);
  assert.match(gitignore, /\.env\*/);
});

test('no source, test, or config file contains hardcoded API keys or webhook secrets', () => {
  const files = collectProjectFiles(ROOT_DIR);
  assert.ok(files.length > 10, 'Expected project files to be scanned');

  const findings: string[] = [];
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    const rel = path.relative(ROOT_DIR, filePath);
    for (const { label, regex } of SECRET_PATTERNS) {
      regex.lastIndex = 0;
      if (regex.test(content)) {
        findings.push(`${rel}: matched ${label}`);
      }
    }
    if (
      rel !== 'src/server/secretHygiene.test.ts' &&
      (/(?:^|\n)[\t ]*import[^\n]*firebase-applet-config/.test(content) ||
        /require\([^)]*firebase-applet-config/.test(content))
    ) {
      findings.push(`${rel}: imports firebase-applet-config`);
    }
  }

  assert.deepEqual(findings, []);
});

test('app operates completely standalone without external Firebase, Stripe, Razorpay, or env secret keys', () => {
  const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf8');
  const forbiddenEnvKeys = [
    'BANK_BRIDGE_SECRET',
    'FIREBASE_API_KEY',
    'FIREBASE_APP_ID',
    'FIREBASE_AUTH_DOMAIN',
    'FIREBASE_DATABASE_ID',
    'FIREBASE_MESSAGING_SENDER_ID',
    'FIREBASE_PROJECT_ID',
    'FIREBASE_STORAGE_BUCKET',
    'GATEWAY_API_KEY',
    'GATEWAY_WEBHOOK_SECRET',
    'RAZORPAY_KEY_ID',
    'RAZORPAY_KEY_SECRET',
    'STRIPE_SECRET_KEY',
  ];
  for (const keyName of forbiddenEnvKeys) {
    assert.equal(
      envExample.includes(keyName),
      false,
      `.env.example should not require ${keyName}`
    );
  }

  const appSource = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf8');
  assert.equal(
    /from\s+['"][^'"]*firebase|from\s+['"]\.\/lib\/gatewayStore['"]|signInWithPopup/i.test(appSource),
    false,
    'src/App.tsx must not import or call Firebase/Firestore'
  );
});

