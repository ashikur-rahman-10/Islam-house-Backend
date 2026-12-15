import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveDiscounts } from '../services/discountPolicy.js';
import { changedFields } from '../utils/diff.js';
import { P, ROLES, hasPermission } from '../config/permissions.js';

const base = { canApply: true, canApprove: false, maxPercent: 10 };
const line = (o = {}) => ({ unitPrice: 200, quantity: 2, ...o });

test('a sale with no discount always passes, even without discount permission', () => {
  const r = resolveDiscounts({ lines: [line()], canApply: false, canApprove: false, maxPercent: 10 });
  assert.equal(r.ok, true); assert.equal(r.discountTotal, 0);
});

test('discounts need permission', () => {
  const r = resolveDiscounts({ ...base, canApply: false, lines: [line({ discountAmount: 5 })] });
  assert.equal(r.ok, false); assert.equal(r.status, 403);
});

test('item percentage becomes an amount and master price is untouched', () => {
  const r = resolveDiscounts({ ...base, lines: [line({ discountPercent: 5 })] });
  assert.equal(r.ok, true);
  assert.equal(r.lines[0].discountAmount, 20);
  assert.equal(r.lines[0].unitPrice, 200);
  assert.equal(r.discountTotal, 20);
});

test('bill percentage applies after item discounts', () => {
  const r = resolveDiscounts({ ...base, maxPercent: 50, lines: [line({ discountAmount: 40 })], orderDiscountPercent: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.orderDiscount, 36);
  assert.equal(r.discountTotal, 76);
});

test('over the limit is refused without approval permission', () => {
  const r = resolveDiscounts({ ...base, lines: [line({ discountPercent: 20 })] });
  assert.equal(r.ok, false); assert.equal(r.status, 403); assert.match(r.error, /10%/);
});

test('an approver can exceed the limit and the result is flagged', () => {
  const r = resolveDiscounts({ ...base, canApprove: true, lines: [line({ discountPercent: 20 })] });
  assert.equal(r.ok, true); assert.equal(r.needsApproval, true);
});

test('one heavily discounted item cannot hide inside a big bill', () => {
  const r = resolveDiscounts({ ...base, lines: [line({ unitPrice: 10, quantity: 1, discountPercent: 50 }), line({ unitPrice: 1000, quantity: 1 })] });
  assert.equal(r.ok, false);
});

test('bad input is rejected', () => {
  assert.equal(resolveDiscounts({ ...base, lines: [line({ discountAmount: 5, discountPercent: 5 })] }).ok, false);
  assert.equal(resolveDiscounts({ ...base, lines: [line({ discountAmount: 500 })] }).ok, false);
  assert.equal(resolveDiscounts({ ...base, lines: [line({ discountPercent: 101 })] }).ok, false);
  assert.equal(resolveDiscounts({ ...base, lines: [line()], orderDiscount: 5, orderDiscountPercent: 5 }).ok, false);
});

test('cent rounding is exact', () => {
  const r = resolveDiscounts({ ...base, maxPercent: 100, lines: [{ unitPrice: 33.33, quantity: 3, discountPercent: 10 }] });
  assert.equal(r.lines[0].discountAmount, 10);
});

test('role defaults: sales executive can discount but not approve; admin can approve', () => {
  assert.ok(hasPermission({ role: ROLES.SALES_EXECUTIVE }, P.DISCOUNTS_APPLY));
  assert.ok(!hasPermission({ role: ROLES.SALES_EXECUTIVE }, P.DISCOUNTS_APPROVE));
  assert.ok(hasPermission({ role: ROLES.ADMIN }, P.DISCOUNTS_APPROVE));
  assert.ok(!hasPermission({ role: ROLES.ACCOUNTANT }, P.DISCOUNTS_APPLY));
});

test('changedFields reports only real changes (customer audit old/new)', () => {
  const d = changedFields({ name: 'A', phone: '01711111111', email: '' }, { name: 'A', phone: '01722222222' }, ['name', 'phone', 'email']);
  assert.deepEqual(d, { before: { phone: '01711111111' }, after: { phone: '01722222222' } });
  assert.equal(changedFields({ name: 'A' }, { name: 'A' }, ['name']), null);
});
