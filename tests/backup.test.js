import test from 'node:test';
import assert from 'node:assert/strict';
import { BSON } from 'mongodb';
import { BACKUP_COLLECTIONS, CLEAR_PHRASE, RESTORE_PHRASE } from '../services/backupService.js';
import { P, SUPER_ONLY_PERMISSIONS, hasPermission } from '../config/permissions.js';

test('backup keeps real data and skips logins', () => {
  for (const must of ['sales', 'books', 'customers', 'supplierPayments', 'supplierBills', 'invoiceCounters', 'users', 'settings']) assert.ok(BACKUP_COLLECTIONS.includes(must), must);
  for (const never of ['employeeSessions', 'loginAttempts']) assert.ok(!BACKUP_COLLECTIONS.includes(never), never);
});

test('canonical EJSON keeps ObjectIds and dates exactly through a save and restore', () => {
  const id = new BSON.ObjectId();
  const doc = { _id: id, supplierId: new BSON.ObjectId(), paidAt: new Date('2026-12-19T10:00:00Z'), amount: 10000.5, note: 'x' };
  const text = JSON.stringify(BSON.EJSON.serialize(doc, { relaxed: false }));
  const back = BSON.EJSON.deserialize(JSON.parse(text), { relaxed: false });
  assert.ok(back._id instanceof BSON.ObjectId && back._id.equals(id));
  assert.ok(back.paidAt instanceof Date && back.paidAt.getTime() === doc.paidAt.getTime());
  assert.equal(Number(back.amount.value ?? back.amount), 10000.5); // kept as a real BSON double, which the driver stores as such
});

test('only a Super Admin can back up, restore or clear data', () => {
  assert.ok(SUPER_ONLY_PERMISSIONS.includes(P.DATA_BACKUP));
  assert.equal(hasPermission({ role: 'super_admin' }, P.DATA_BACKUP), true);
  assert.equal(hasPermission({ role: 'admin' }, P.DATA_BACKUP), false);
  assert.equal(RESTORE_PHRASE, 'RESTORE');
  assert.equal(CLEAR_PHRASE, 'DELETE ALL DATA');
});
