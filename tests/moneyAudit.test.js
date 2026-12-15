import test from 'node:test';
import assert from 'node:assert/strict';
import { computeSaleTotals, computeDue, computeReturnSettlement, lineRefund, toCents } from '../services/financeMath.js';
import { resolveDiscounts } from '../services/discountPolicy.js';
import { auditSale, auditOrder, notesForSale } from '../services/moneyAudit.js';

// small deterministic random generator so a failure can be reproduced
let seed = 12345;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const price = () => int(500, 250000) / 100; // 5.00 .. 2500.00

function randomSale() {
  const lines = Array.from({ length: int(1, 6) }, (_, i) => {
    const unitPrice = price(); const quantity = int(1, 5);
    const gross = toCents(unitPrice) * quantity;
    return { bookId: `b${i}`, quantity, unitPrice, discountAmount: rnd() < 0.4 ? int(0, gross) / 100 : 0, unitCost: unitPrice * 0.6 };
  });
  const net = lines.reduce((s, l) => s + toCents(l.unitPrice) * l.quantity - toCents(l.discountAmount), 0);
  return computeSaleTotals({ lines, orderDiscount: rnd() < 0.4 ? int(0, net) / 100 : 0, shippingFee: rnd() < 0.5 ? int(0, 200) : 0 });
}

test('500 random sales: every total adds up to the cent', () => {
  for (let n = 0; n < 500; n++) {
    const t = randomSale();
    const lineTotals = t.items.reduce((s, i) => s + toCents(i.lineTotal), 0);
    const lineDisc = t.items.reduce((s, i) => s + toCents(i.discountAmount), 0);
    assert.equal(lineTotals, toCents(t.subtotal) - toCents(t.discountTotal), `line totals, sale ${n}`);
    assert.equal(lineDisc, toCents(t.discountTotal), `discounts, sale ${n}`);
    assert.equal(toCents(t.grandTotal), toCents(t.subtotal) - toCents(t.discountTotal) + toCents(t.shippingFee), `grand total, sale ${n}`);
    assert.ok(t.items.every((i) => toCents(i.lineTotal) >= 0), 'no negative line');
  }
});

test('500 random sales: a stored sale built from them passes the audit', () => {
  seed = 777;
  for (let n = 0; n < 500; n++) {
    const t = randomSale();
    const paid = rnd() < 0.5 ? t.grandTotal : int(0, toCents(t.grandTotal)) / 100;
    const dueAmount = computeDue({ grandTotal: t.grandTotal, paidAmount: paid });
    const sale = { ...t, paidAmount: paid, refundedAmount: 0, returnedAmount: 0, dueAmount, paymentStatus: dueAmount <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid' };
    const pays = paid > 0 ? [{ paymentType: 'collection', verificationStatus: 'verified', amount: paid }] : [];
    assert.deepEqual(auditSale(sale, { payments: pays, returns: [] }), [], `sale ${n}`);
  }
});

test('returning every unit of every line refunds exactly what the customer paid for the goods', () => {
  seed = 4242;
  for (let n = 0; n < 300; n++) {
    const t = randomSale();
    let refunded = 0;
    for (const l of t.items) {
      let returnedQty = 0; let refundedSoFar = 0;
      while (returnedQty < l.quantity) { // return one unit at a time, the last one absorbs rounding
        const r = lineRefund({ lineTotal: l.lineTotal, qtySold: l.quantity, alreadyReturnedQty: returnedQty, alreadyRefunded: refundedSoFar, qty: 1 });
        refundedSoFar = (toCents(refundedSoFar) + toCents(r)) / 100; returnedQty += 1;
      }
      assert.equal(toCents(refundedSoFar), toCents(l.lineTotal), `line refund, sale ${n}`);
      refunded += toCents(refundedSoFar);
    }
    assert.equal(refunded, toCents(t.subtotal) - toCents(t.discountTotal));
  }
});

test('return settlement: customer who paid in full gets the goods value back, nobody ends up owing', () => {
  const s = computeReturnSettlement({ grandTotal: 1000, paidAmount: 1000, returnValue: 400 });
  assert.deepEqual(s, { refund: 400, newDue: 0, newReturned: 400 });
  const unpaid = computeReturnSettlement({ grandTotal: 1000, paidAmount: 0, returnValue: 400 });
  assert.deepEqual(unpaid, { refund: 0, newDue: 600, newReturned: 400 }); // a return first reduces what is owed
  const part = computeReturnSettlement({ grandTotal: 1000, paidAmount: 300, returnValue: 400 });
  assert.deepEqual(part, { refund: 0, newDue: 300, newReturned: 400 });
  assert.equal(computeDue({ grandTotal: 1000, returnedAmount: 400, paidAmount: 300 }), 300);
});

test('percentage discounts: the amount the POS screen shows is the amount the server charges', () => {
  seed = 99;
  const centsRound = (x) => Math.round(x); // what the screen now does, in whole cents
  for (let n = 0; n < 500; n++) {
    const unit = price(); const qty = int(1, 5); const pct = int(1, 30);
    const server = resolveDiscounts({ lines: [{ unitPrice: unit, quantity: qty, discountPercent: pct }], canApply: true, canApprove: true, maxPercent: 100 });
    const screenCents = centsRound((toCents(unit) * qty * pct) / 100);
    assert.equal(toCents(server.lines[0].discountAmount), screenCents, `item ${unit} x ${qty} at ${pct}%`);
  }
});

test('the audit catches every kind of broken number', () => {
  const good = computeSaleTotals({ lines: [{ bookId: 'a', quantity: 2, unitPrice: 450, discountAmount: 45 }], orderDiscount: 20, shippingFee: 60 });
  const base = { ...good, paidAmount: 0, refundedAmount: 0, returnedAmount: 0, dueAmount: good.grandTotal, paymentStatus: 'unpaid' };
  assert.deepEqual(auditSale(base), []);
  const codes = (s, ctx) => auditSale(s, ctx).map((i) => i.code);
  assert.ok(codes({ ...base, grandTotal: base.grandTotal + 1 }).includes('GRAND_TOTAL'));
  assert.ok(codes({ ...base, subtotal: base.subtotal + 5 }).includes('SUBTOTAL'));
  assert.ok(codes({ ...base, discountTotal: 1 }).includes('DISCOUNT_TOTAL'));
  assert.ok(codes({ ...base, dueAmount: 10 }).includes('DUE'));
  assert.ok(codes({ ...base, paymentStatus: 'paid' }).includes('PAYMENT_STATUS'));
  assert.ok(codes({ ...base, paidAmount: 100, dueAmount: base.grandTotal - 100, paymentStatus: 'partial' }, { payments: [] }).includes('PAID_VS_PAYMENTS'));
  assert.ok(codes({ ...base, returnedAmount: 50, dueAmount: base.grandTotal - 50 }, { returns: [] }).includes('RETURNED_VS_RETURNS'));
  assert.ok(codes({ ...base, refundedAmount: 20 }, { payments: [] }).includes('REFUNDED_VS_PAYMENTS'));
  // pending (not yet verified) payments must NOT count as paid
  const paid = { ...base, paidAmount: 100, dueAmount: base.grandTotal - 100, paymentStatus: 'partial' };
  assert.ok(codes(paid, { payments: [{ paymentType: 'collection', verificationStatus: 'pending', amount: 100 }] }).includes('PAID_VS_PAYMENTS'));
  assert.deepEqual(codes(paid, { payments: [{ paymentType: 'collection', verificationStatus: 'verified', amount: 100 }] }), []);
});

test('orders are audited too, and an unpaid fully-returned sale is explained', () => {
  const t = computeSaleTotals({ lines: [{ bookId: 'a', quantity: 1, unitPrice: 300 }], shippingFee: 60 });
  assert.deepEqual(auditOrder({ ...t, paidAmount: 0 }), []);
  assert.ok(auditOrder({ ...t, grandTotal: 1, paidAmount: 0 }).length > 0);
  assert.ok(auditOrder({ ...t, paidAmount: t.grandTotal + 10 }).some((i) => i.code === 'OVERPAID'));
  assert.equal(notesForSale({ grandTotal: 300, returnedAmount: 300, paidAmount: 0, refundedAmount: 0 }).length, 1);
  assert.equal(notesForSale({ grandTotal: 300, returnedAmount: 0, paidAmount: 300, refundedAmount: 0 }).length, 0);
});

test('an opening due from the old software passes the audit; a cancelled one is not flagged', () => {
  const base = { saleChannel: 'opening', items: [], subtotal: 1500, discountTotal: 0, shippingFee: 0, grandTotal: 1500, paidAmount: 0, refundedAmount: 0, returnedAmount: 0 };
  assert.deepEqual(auditSale({ ...base, dueAmount: 1500, paymentStatus: 'unpaid', status: 'finalized' }), []);
  assert.deepEqual(auditSale({ ...base, dueAmount: 0, paymentStatus: 'cancelled', status: 'cancelled' }), []);
});
