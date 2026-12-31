import test from 'node:test';
import assert from 'node:assert/strict';
import { assertNoSecrets, scanSecrets } from '../lib/secrets.js';

test('scanSecrets flags common credential patterns without echoing raw token', () => {
  const fakeGh = 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8';
  const hits = scanSecrets(`token=${fakeGh}`);
  assert.equal(hits.length, 1);
  assert.ok(!hits[0].preview.includes(fakeGh));

  assert.throws(
    () => assertNoSecrets('-----BEGIN RSA PRIVATE KEY-----\nabc', 'notes'),
    /secret-shaped content detected/
  );
  assert.throws(
    () => assertNoSecrets('key=sk-proj-1234567890abcdefghijklmnop', 'signal'),
    /secret-shaped content detected/
  );
});

test('scanSecrets permits ordinary engineering text and commit hashes', () => {
  const clean = "[HD's Claude] backend/webhooks | DONE | commit:7a3c9f1 | All 14 tests pass";
  assert.equal(scanSecrets(clean).length, 0);
  assert.doesNotThrow(() => assertNoSecrets(clean, 'signal'));
});
