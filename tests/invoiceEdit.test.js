import test from 'node:test';
import assert from 'node:assert/strict';
import { checkInvoiceEdit, editDeadline, windowOf } from '../config/invoiceEdit.js';
import { P } from '../config/permissions.js';

const made = new Date('2026-12-19T10:00:00+06:00'); // 10:00 in Dhaka
const sale = { finalizedAt: made, salesExecutiveId: 'u1' };
const user = (extra = {}) => ({ _id: 'u1', role: 'cashier', permissions: [P.INVOICES_EDIT], ...extra });
const at = (iso) => new Date(iso);


test('invoice edit: needs the permission', () => {
  const r = checkInvoiceEdit({ user: { _id: 'u1', role: 'cashier', permissions: [] }, sale, now: made });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
});
test('invoice edit: defaults to 30 minutes', () => {
  assert.equal(windowOf(user()), '30m');
  assert.equal(checkInvoiceEdit({ user: user(), sale, now: at('2026-12-19T10:29:00+06:00') }).ok, true);
  assert.equal(checkInvoiceEdit({ user: user(), sale, now: at('2026-12-19T10:31:00+06:00') }).ok, false);
});
test('invoice edit: 6 hours and 1 day', () => {
  assert.equal(checkInvoiceEdit({ user: user({ invoiceEditWindow: '6h' }), sale, now: at('2026-12-19T15:59:00+06:00') }).ok, true);
  assert.equal(checkInvoiceEdit({ user: user({ invoiceEditWindow: '6h' }), sale, now: at('2026-12-19T16:01:00+06:00') }).ok, false);
  assert.equal(checkInvoiceEdit({ user: user({ invoiceEditWindow: '1d' }), sale, now: at('2026-12-20T09:59:00+06:00') }).ok, true);
  assert.equal(checkInvoiceEdit({ user: user({ invoiceEditWindow: '1d' }), sale, now: at('2026-12-20T10:01:00+06:00') }).ok, false);
});
test('invoice edit: invoice day = until midnight Dhaka time, even for a late invoice', () => {
  const late = { ...sale, finalizedAt: at('2026-12-19T23:50:00+06:00') };
  const u = user({ invoiceEditWindow: 'same_day' });
  assert.equal(checkInvoiceEdit({ user: u, sale: late, now: at('2026-12-19T23:59:00+06:00') }).ok, true);
  assert.equal(checkInvoiceEdit({ user: u, sale: late, now: at('2026-12-20T00:01:00+06:00') }).ok, false);
  assert.equal(editDeadline('same_day', made).toISOString(), at('2026-12-20T00:00:00+06:00').toISOString());
});
test('invoice edit: "always" has no limit, super admin is always allowed', () => {
  assert.equal(checkInvoiceEdit({ user: user({ invoiceEditWindow: 'always' }), sale, now: at('2030-01-01T00:00:00+06:00') }).ok, true);
  assert.equal(checkInvoiceEdit({ user: { _id: 'x', role: 'super_admin' }, sale, now: at('2030-01-01T00:00:00+06:00') }).ok, true);
});
test('invoice edit: someone without "view all sales" can only edit their own invoices', () => {
  assert.equal(checkInvoiceEdit({ user: user({ _id: 'u2' }), sale, now: made }).ok, false);
});
