import test from 'node:test';
import assert from 'node:assert/strict';
import { planFifo, planReturn, costOfAllocations, averageCost } from '../services/batchMath.js';
import { computeSaleTotals, landedUnitCosts } from '../services/financeMath.js';
import { normalizePhone, searchDigits } from '../utils/phone.js';
import { agingBucket, ageInDays } from '../services/reportMath.js';

const A = { _id: 'a', receivedAt: '2026-01-01', quantityRemaining: 100, quantityReserved: 0, landedUnitCost: 200 };
const B = { _id: 'b', receivedAt: '2026-03-01', quantityRemaining: 50, quantityReserved: 0, landedUnitCost: 230 };

test('Batch A and Batch B keep different costs; landed cost includes freight', () => {
  assert.equal(A.landedUnitCost, 200);
  assert.equal(B.landedUnitCost, 230);
  assert.deepEqual(landedUnitCosts([{ unitCost: 180, quantity: 50 }], 450), [189]);
});

test('FIFO takes the older batch first', () => {
  const { allocations, costTotal } = planFifo([B, A], 30); // order of input must not matter
  assert.deepEqual(allocations, [{ batchId: 'a', quantity: 30, unitCost: 200 }]);
  assert.equal(costTotal, 6000);
});

test('FIFO spans batches: 120 copies = 100@200 + 20@230', () => {
  const { allocations, costTotal } = planFifo([A, B], 120);
  assert.deepEqual(allocations, [{ batchId: 'a', quantity: 100, unitCost: 200 }, { batchId: 'b', quantity: 20, unitCost: 230 }]);
  assert.equal(costTotal, 24600);
  assert.equal(averageCost(allocations), 205);
});

test('FIFO ignores reserved copies and refuses to oversell', () => {
  const reserved = { ...A, quantityReserved: 90 };            // only 10 free in batch A
  assert.deepEqual(planFifo([reserved, B], 15).allocations.map((a) => [a.batchId, a.quantity]), [['a', 10], ['b', 5]]);
  assert.throws(() => planFifo([A, B], 151), /Insufficient stock/);
  assert.throws(() => planFifo([], 1), /Insufficient stock/);
  assert.throws(() => planFifo([A], 0), /Quantity/);
});

test('sale COGS uses the real batch allocation cost, not an average', () => {
  const { allocations, costTotal } = planFifo([A, B], 120);
  const t = computeSaleTotals({ lines: [{ bookId: 'x', quantity: 120, unitPrice: 300, costTotal }] });
  assert.equal(t.items[0].costTotal, 24600);
  assert.equal(costOfAllocations(allocations), 24600);
});

test('return goes back to the batches it was sold from, honouring earlier returns', () => {
  const sold = [{ batchId: 'a', quantity: 100, unitCost: 200 }, { batchId: 'b', quantity: 20, unitCost: 230 }];
  assert.deepEqual(planReturn(sold, new Map(), 5), [{ batchId: 'a', quantity: 5, unitCost: 200 }]);
  assert.deepEqual(planReturn(sold, new Map([['a', 98]]), 5), [{ batchId: 'a', quantity: 2, unitCost: 200 }, { batchId: 'b', quantity: 3, unitCost: 230 }]);
  assert.throws(() => planReturn(sold, new Map([['a', 100], ['b', 20]]), 1), /exceeds/);
});

test('phone normalisation keeps searching consistent across formats', () => {
  assert.equal(normalizePhone('01712-345678'), '01712345678');
  assert.equal(normalizePhone('+880 1712 345678'), '01712345678');
  assert.equal(normalizePhone('1712345678'), '01712345678');
  assert.equal(searchDigits('0171 2'), '01712');
  assert.equal(searchDigits('abc'), '');
});

test('due aging buckets', () => {
  assert.deepEqual([0, 30, 31, 60, 61, 90, 91, 400].map(agingBucket), ['0-30', '0-30', '31-60', '31-60', '61-90', '61-90', '90+', '90+']);
  assert.equal(ageInDays('2026-01-01', new Date('2026-01-11')), 10);
});

// ---------------- expiry (medicine): first-expiry-first-out ----------------
const X1 = { _id: 'x1', receivedAt: '2026-01-01', quantityRemaining: 10, quantityReserved: 0, landedUnitCost: 5, expiryDate: '2027-01-01' };
const X2 = { _id: 'x2', receivedAt: '2026-02-01', quantityRemaining: 10, quantityReserved: 0, landedUnitCost: 6, expiryDate: '2026-12-01' };
const OLD = { _id: 'x0', receivedAt: '2025-01-01', quantityRemaining: 10, quantityReserved: 0, landedUnitCost: 4, expiryDate: '2026-06-01' };
const NOW = new Date('2026-10-28');

test('with expiry tracking the batch that expires first is sold first, not the oldest purchase', () => {
  const { allocations } = planFifo([X1, X2], 15, { fefo: true, now: NOW });
  assert.deepEqual(allocations.map((a) => [a.batchId, a.quantity]), [['x2', 10], ['x1', 5]]);
});

test('expired batches are never sold; without expiry tracking nothing changes', () => {
  assert.deepEqual(planFifo([OLD, X1], 5, { fefo: true, now: NOW }).allocations.map((a) => a.batchId), ['x1']);
  assert.throws(() => planFifo([OLD], 1, { fefo: true, now: NOW }), /Insufficient stock/);
  assert.deepEqual(planFifo([OLD, X1], 5).allocations.map((a) => a.batchId), ['x0']); // plain FIFO still uses the oldest
  const noExpiry = { _id: 'n', receivedAt: '2026-03-01', quantityRemaining: 5, quantityReserved: 0, landedUnitCost: 1 };
  assert.deepEqual(planFifo([noExpiry, X1], 12, { fefo: true, now: NOW }).allocations.map((a) => a.batchId), ['x1', 'n']); // dated first, undated last
});
