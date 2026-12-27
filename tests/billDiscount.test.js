import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSaleTotals, lineRefund } from '../services/financeMath.js';

test('40% and 50% lines with an 80 taka bill discount stay in whole taka', () => {
  const t = computeSaleTotals({ lines: [{ quantity: 4, unitPrice: 200, discountAmount: 320 }, { quantity: 5, unitPrice: 1350, discountAmount: 3375 }], orderDiscount: 80 });
  assert.equal(t.grandTotal, 3775);
  assert.ok(t.items.every((i) => Number.isInteger(i.lineTotal) && Number.isInteger(i.billShare)));
  assert.equal(t.items[0].billShare + t.items[1].billShare, 80);
  assert.deepEqual(t.items.map((i) => i.lineTotal + i.billShare), [480, 3375]); // what the invoice prints
  assert.equal(lineRefund({ lineTotal: 470, qtySold: 4, alreadyReturnedQty: 0, alreadyRefunded: 0, qty: 1 }), 118);
});
