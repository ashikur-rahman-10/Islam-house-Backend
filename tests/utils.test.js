import test from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../utils/redact.js';
import { flatten } from '../utils/flatten.js';

test('redact hides secrets at any depth, keeps normal data', () => {
  const out = redact({
    name: 'A', idToken: 'x', nested: { Password: 'p', ok: 1 }, list: [{ apiSecret: 's', v: 2 }],
  });
  assert.equal(out.name, 'A');
  assert.equal(out.idToken, '[REDACTED]');
  assert.equal(out.nested.Password, '[REDACTED]');
  assert.equal(out.nested.ok, 1);
  assert.equal(out.list[0].apiSecret, '[REDACTED]');
  assert.equal(out.list[0].v, 2);
});

test('redact keeps dates and null intact', () => {
  const d = new Date();
  assert.equal(redact({ d }).d, d);
  assert.equal(redact(null), null);
});

test('flatten builds dot paths so partial settings updates do not wipe siblings', () => {
  assert.deepEqual(
    flatten({ company: { name: 'X' }, stock: { allowNegativeStock: false }, currency: 'BDT' }),
    { 'company.name': 'X', 'stock.allowNegativeStock': false, currency: 'BDT' },
  );
});
