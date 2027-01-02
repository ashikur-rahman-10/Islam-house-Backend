import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.EMPLOYEE_JWT_SECRET ||= 'test-secret-test-secret-test-secret-123';
const { readPriceProof, saleTime, signPrice } = await import('../services/offlineService.js');

test('a signed price is accepted and an altered one is not', () => {
  const proof = { mrp: 500, wholesale: null, token: signPrice('b1', 500, null) };
  assert.deepEqual(readPriceProof('b1', proof), { mrp: 500, wholesale: null });
  assert.equal(readPriceProof('b1', { ...proof, mrp: 100 }), null);
  assert.equal(readPriceProof('b2', proof), null);
  assert.equal(readPriceProof('b1', { ...proof, token: signPrice('b1', 500, null, Date.now() - 90 * 86400000) }), null);
});

test('the printed time is kept unless the PC clock is clearly wrong', () => {
  const now = new Date('2027-01-02T10:00:00Z');
  assert.equal(saleTime('2027-01-01T09:00:00Z', now).toISOString(), '2027-01-01T09:00:00.000Z');
  assert.equal(saleTime('2028-01-01T09:00:00Z', now), now);
  assert.equal(saleTime('2020-01-01T09:00:00Z', now), now);
});
