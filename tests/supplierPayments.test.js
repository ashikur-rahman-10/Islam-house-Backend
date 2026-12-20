import test from 'node:test';
import assert from 'node:assert/strict';
import { settle, VENDOR_PAYMENT_PREFIX } from '../services/supplierPaymentService.js';
import { P, hasPermission, ALL_ASSIGNABLE, PERMISSION_CATALOG } from '../config/permissions.js';

test('vendor payment: paid money and the waived discount both reduce what we owe', () => {
  assert.equal(settle(50070, 50000, 70), 0); // bill 50,070, negotiated 70 off, paid 50,000
  assert.equal(settle(100000, 40000, 0), 60000); // part payment
  assert.equal(settle(1000, 0, 1000), 0); // vendor waives the rest
  assert.equal(settle(100, 150, 0), -50); // over-paid = advance
  assert.equal(settle(0.3, 0.1, 0.2), 0); // no float drift
});

test('vendor payments are numbered differently from customer payments', () => {
  assert.equal(VENDOR_PAYMENT_PREFIX, 'SPAY');
});

test('supplier permissions exist, are assignable, and sit in their own group', () => {
  const keys = [P.SUPPLIERS_VIEW, P.SUPPLIERS_ADD, P.SUPPLIERS_EDIT, P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD];
  for (const k of keys) assert.ok(ALL_ASSIGNABLE.includes(k), k);
  assert.ok(PERMISSION_CATALOG.some((g) => g.id === 'suppliers'));
  assert.equal(hasPermission({ role: 'admin' }, P.SUPPLIERS_EDIT), true);
  assert.equal(hasPermission({ role: 'manager' }, P.SUPPLIERS_EDIT), false); // editing a supplier is granted per person
  assert.equal(hasPermission({ role: 'manager' }, P.SUPPLIER_PAYMENTS_ADD), true);
  assert.equal(hasPermission({ role: 'sales_executive' }, P.SUPPLIERS_VIEW), false);
  assert.equal(hasPermission({ role: 'warehouse_manager' }, P.SUPPLIER_PAYMENTS_ADD), false);
});

test('bill 6867 of 20,060: pay 10,000 and waive 60, 10,000 stays due on that bill; later it can be paid', () => {
  const afterFirst = settle(20060, 10000, 60);
  assert.equal(afterFirst, 10000);
  assert.equal(settle(afterFirst, 4000, 0), 6000); // part payment of what is left
  assert.equal(settle(6000, 6000, 0), 0); // settled in full
  assert.equal(settle(12000, 12000, 0), 0); // the opening balance, paid in full
});
