import test from 'node:test';
import assert from 'node:assert/strict';
import { BSON } from 'mongodb';
import { BACKUP_COLLECTIONS, BACKUP_GROUPS, CLEAR_PHRASE, RESTORE_PHRASE, confirmWith, isFreshLogin } from '../services/backupService.js';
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

test('a Google (Firebase) Super Admin confirms with a fresh Google sign-in, an employee with a password', () => {
  assert.equal(confirmWith('employee'), 'password');
  assert.equal(confirmWith('firebase'), 'google');
  const now = Date.parse('2026-12-21T10:00:00Z');
  const at = (minutesAgo) => ({ uid: 'u1', auth_time: Math.floor((now - minutesAgo * 60000) / 1000) });
  assert.equal(isFreshLogin(at(1), 'u1', now), true);
  assert.equal(isFreshLogin(at(4), 'u1', now), true);
  assert.equal(isFreshLogin(at(6), 'u1', now), false); // an old session is not enough
  assert.equal(isFreshLogin(at(1), 'someone-else', now), false); // must be the same person
  assert.equal(isFreshLogin(null, 'u1', now), false);
  assert.equal(isFreshLogin({ uid: 'u1' }, 'u1', now), false);
});

test('every data collection is in exactly one backup group, and invoice QR tokens are kept', () => {
  const all = BACKUP_GROUPS.flatMap((g) => g.collections);
  assert.equal(new Set(all).size, all.length);
  assert.deepEqual([...all].sort(), [...BACKUP_COLLECTIONS].sort());
  assert.ok(BACKUP_GROUPS.find((g) => g.id === 'users').collections.includes('users'));
  assert.ok(BACKUP_GROUPS.find((g) => g.id === 'sales').collections.includes('invoiceAccessTokens')); // printed QR codes must keep working
  for (const id of ['users', 'catalog', 'sales', 'suppliers', 'money']) assert.ok(BACKUP_GROUPS.some((g) => g.id === id), id);
});
