import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rulesContent = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'));

test('firestore.rules starts with rules_version 2 and global default-deny catch-all', () => {
  assert.match(rulesContent, /rules_version = '2';/);
  assert.match(rulesContent, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);
});

test('every collection in firebase-blueprint.json has an explicit match block in firestore.rules', () => {
  const paths = Object.keys(blueprint.firestore);
  assert.ok(paths.length >= 4);
  for (const colPath of paths) {
    const normalized = colPath.startsWith('/') ? colPath : `/${colPath}`;
    assert.ok(
      rulesContent.includes(`match ${normalized}`),
      `Missing match block for ${normalized}`
    );
  }
});

test('firestore.rules enforces email_verified, strict hasOnly, terminal state locks, and scoped list queries', () => {
  assert.match(rulesContent, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesContent, /data\.keys\(\)\.hasOnly\(/);
  assert.match(rulesContent, /affectedKeys\(\)\.hasOnly\(/);
  assert.match(rulesContent, /!\(existing\(\)\.status in \['REFUNDED', 'BLOCKED', 'EXPIRED'\]\)/);
  assert.doesNotMatch(rulesContent, /allow list:\s*if\s*isSignedIn\(\)\s*;/);
  assert.match(rulesContent, /match \/webhookDeliveries\/\{deliveryId\}[\s\S]*allow update:\s*if false;[\s\S]*allow delete:\s*if false;/);
});
