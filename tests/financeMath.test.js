import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSaleTotals, computeDue, computeReturnSettlement, lineRefund,
  weightedAverageCost, landedUnitCosts, paymentStatusOf, round2,
} from '../services/financeMath.js';
import { dhakaRange } from '../utils/dateRange.js';

const line = (o) => ({ bookId: 'b', quantity: 1, unitPrice: 100, unitCost: 60, ...o });

test('sale totals: subtotal, line discount, shipping, COGS', () => {
  const t = computeSaleTotals({
    lines: [line({ bookId: 'a', quantity: 2, unitPrice: 300, unitCost: 180, discountAmount: 30 })],
    shippingFee: 70,
  });
  assert.equal(t.subtotal, 600);
  assert.equal(t.discountTotal, 30);
  assert.equal(t.items[0].lineTotal, 570);
  assert.equal(t.items[0].costTotal, 360);
  assert.equal(t.grandTotal, 640); // 600 - 30 + 70
});

test('order discount is spread over lines and always sums exactly', () => {
  const t = computeSaleTotals({
    lines: [line({ bookId: 'a', unitPrice: 100 }), line({ bookId: 'b', unitPrice: 100 }), line({ bookId: 'c', unitPrice: 100 })],
    orderDiscount: 10,
  });
  assert.equal(round2(t.items.reduce((s, i) => s + i.discountAmount, 0)), 10);
  assert.equal(t.discountTotal, 10);
  assert.equal(round2(t.items.reduce((s, i) => s + i.lineTotal, 0)), 290);
  assert.equal(t.grandTotal, 290);
});

test('rejects bad quantity, over-discount, empty cart', () => {
  assert.throws(() => computeSaleTotals({ lines: [line({ quantity: 0 })] }), /Quantity/);
  assert.throws(() => computeSaleTotals({ lines: [line({ quantity: 1.5 })] }), /Quantity/);
  assert.throws(() => computeSaleTotals({ lines: [line({ discountAmount: 101 })] }), /Line discount/);
  assert.throws(() => computeSaleTotals({ lines: [line()], orderDiscount: 101 }), /Discount/);
  assert.throws(() => computeSaleTotals({ lines: [] }), /At least one item/);
});

test('no floating point drift (0.1 + 0.2 style prices)', () => {
  const t = computeSaleTotals({ lines: [line({ unitPrice: 0.1, quantity: 3 }), line({ bookId: 'x', unitPrice: 0.2 })] });
  assert.equal(t.grandTotal, 0.5);
});

test('partial payment -> due -> return reduces due before any refund', () => {
  // invoice 600, customer paid 200 => due 400
  assert.equal(computeDue({ grandTotal: 600, paidAmount: 200 }), 400);
  // returns 1 of 2 books (300): due drops to 100, nothing refunded
  const r = computeReturnSettlement({ grandTotal: 600, paidAmount: 200, returnValue: 300 });
  assert.deepEqual(r, { refund: 0, newDue: 100, newReturned: 300 });
});

test('return larger than the remaining due refunds only the cash already paid', () => {
  // invoice 600, paid 200, return everything (600) => customer is owed 200
  const r = computeReturnSettlement({ grandTotal: 600, paidAmount: 200, returnValue: 600 });
  assert.equal(r.refund, 200);
  assert.equal(r.newDue, 0);
  // after the refund is paid out the invoice nets to zero
  assert.equal(computeDue({ grandTotal: 600, returnedAmount: 600, paidAmount: 200, refundedAmount: 200 }), 0);
});

test('fully paid sale, one of two returned -> refund equals the line value', () => {
  const r = computeReturnSettlement({ grandTotal: 600, paidAmount: 600, returnValue: 300 });
  assert.equal(r.refund, 300);
});

test('line refund is proportional and the last unit absorbs rounding cents', () => {
  const base = { lineTotal: 100, qtySold: 3 };
  const a = lineRefund({ ...base, alreadyReturnedQty: 0, alreadyRefunded: 0, qty: 1 });
  const b = lineRefund({ ...base, alreadyReturnedQty: 1, alreadyRefunded: a, qty: 1 });
  const c = lineRefund({ ...base, alreadyReturnedQty: 2, alreadyRefunded: a + b, qty: 1 });
  assert.equal(round2(a + b + c), 100);
  assert.throws(() => lineRefund({ ...base, alreadyReturnedQty: 3, alreadyRefunded: 100, qty: 1 }), /exceeds/);
});

test('weighted average cost and landed cost', () => {
  assert.equal(weightedAverageCost({ onHand: 10, oldCost: 100, qty: 10, unitCost: 120 }), 110);
  assert.equal(weightedAverageCost({ onHand: 0, oldCost: 999, qty: 5, unitCost: 80 }), 80);
  // 50 books at 180 + 450 freight => 189 each
  assert.deepEqual(landedUnitCosts([{ unitCost: 180, quantity: 50 }], 450), [189]);
});

test('payment status labels', () => {
  assert.equal(paymentStatusOf({ dueAmount: 0, paidAmount: 100 }), 'paid');
  assert.equal(paymentStatusOf({ dueAmount: 50, paidAmount: 50 }), 'partial');
  assert.equal(paymentStatusOf({ dueAmount: 50, paidAmount: 0 }), 'unpaid');
});

test('Dhaka date range is inclusive of the last day', () => {
  const { start, end } = dhakaRange('2026-10-01', '2026-10-01');
  assert.equal(start.toISOString(), '2026-09-30T18:00:00.000Z');
  assert.equal(end.toISOString(), '2026-10-01T18:00:00.000Z');
  assert.throws(() => dhakaRange('2026-10-02', '2026-10-01'), /before/);
  assert.throws(() => dhakaRange('10/01/2026', '2026-10-01'), /YYYY-MM-DD/);
});
