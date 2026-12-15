// Employee login against a REAL MongoDB. Skipped unless MONGODB_TEST_URI is set.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

async function boot() {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_emp_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
  process.env.EMPLOYEE_JWT_SECRET = 'z'.repeat(48);
  const db = await import('../../config/db.js');
  await db.connectDB();
  await (await import('../../scripts/createIndexes.js')).createAllIndexes();
  const auth = await import('../../services/employeeAuthService.js');
  const admin = await import('../../services/employeeAdminService.js');
  const { hashPassword } = await import('../../utils/password.js');
  const C = db.getCollections(); const now = new Date();
  const mk = async (username, role, password = 'Correct-Horse-9') => {
    const doc = { name: username, username, passwordHash: await hashPassword(password), role, permissions: [], status: 'active', tokenVersion: 0, createdAt: now };
    return { ...doc, _id: (await C.users.insertOne(doc)).insertedId };
  };
  return { db, C, auth, admin, mk, done: async () => { await db.getDb().dropDatabase(); await db.closeDB(); } };
}

test('login works, wrong password and unknown username get the same answer, 5 failures lock the username', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  await t.mk('ashik1990', 'cashier');
  const ok = await t.auth.login({ username: 'ASHIK1990', password: 'Correct-Horse-9', ip: '1.1.1.1' });
  assert.ok(ok.token);
  const wrong = await t.auth.login({ username: 'ashik1990', password: 'nope', ip: '1.1.1.2' }).catch((e) => e);
  const unknown = await t.auth.login({ username: 'nobody', password: 'nope', ip: '1.1.1.3' }).catch((e) => e);
  assert.equal(wrong.status, 401); assert.equal(unknown.status, 401); assert.equal(wrong.message, unknown.message);
  for (let i = 0; i < 4; i++) await t.auth.login({ username: 'ashik1990', password: 'nope', ip: `2.2.2.${i}` }).catch(() => {});
  const locked = await t.auth.login({ username: 'ashik1990', password: 'Correct-Horse-9', ip: '9.9.9.9' }).catch((e) => e);
  assert.equal(locked.status, 429); // even the right password is refused while locked
  await t.done();
});

test('deactivation: old token rejected at once, login refused, history kept, reports still count the sales', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const boss = await t.mk('boss', 'super_admin'); const ashik = await t.mk('ashik1990', 'cashier');
  const { token } = await t.auth.login({ username: 'ashik1990', password: 'Correct-Horse-9', ip: '3.3.3.3' });
  assert.equal((await t.auth.authenticateEmployee(token)).user.username, 'ashik1990');

  // a sale made by Ashik
  const { insertedId: saleId } = await t.C.sales.insertOne({ invoiceNumber: 'INV-1', createdBy: ashik._id, salesExecutiveId: ashik._id, employeeSnapshot: { employeeId: ashik._id, name: 'ashik1990', username: 'ashik1990', role: 'cashier' }, grandTotal: 500, finalizedAt: new Date() });

  await t.admin.setEmployeeActive({ actor: boss, target: ashik, active: false, reason: 'left the company' });
  await assert.rejects(() => t.auth.authenticateEmployee(token), /ended|deactivated/);   // the old token is dead
  const blocked = await t.auth.login({ username: 'ashik1990', password: 'Correct-Horse-9', ip: '3.3.3.4' }).catch((e) => e);
  assert.equal(blocked.status, 403); assert.match(blocked.message, /deactivated/);
  assert.equal(await t.C.employeeSessions.countDocuments({ userId: ashik._id }), 0);

  const sale = await t.C.sales.findOne({ _id: saleId });
  assert.equal(sale.employeeSnapshot.name, 'ashik1990'); assert.equal(String(sale.createdBy), String(ashik._id)); // history untouched
  const row = await t.C.users.findOne({ _id: ashik._id });
  assert.equal(row.status, 'disabled'); assert.equal(row.deactivationReason, 'left the company'); assert.ok(row.deactivatedAt);
  assert.ok(await t.C.auditLogs.findOne({ action: 'employee.deactivated', entityId: ashik._id }));

  await t.admin.setEmployeeActive({ actor: boss, target: row, active: true });
  assert.ok((await t.auth.login({ username: 'ashik1990', password: 'Correct-Horse-9', ip: '3.3.3.5' })).token);
  await t.done();
});

test('the last Super Admin and your own account cannot be deactivated', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const a = await t.mk('boss', 'super_admin'); const b = await t.mk('boss2', 'super_admin');
  await assert.rejects(() => t.admin.setEmployeeActive({ actor: a, target: a, active: false }), /own account/);
  await t.admin.setEmployeeActive({ actor: a, target: b, active: false, reason: 'x' });
  await assert.rejects(() => t.admin.setEmployeeActive({ actor: { ...b, _id: a._id }, target: { ...a, _id: b._id }, active: false }), /At least one|own account/);
  await t.done();
});

test('changing the password ends every session; logout ends only that session', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const u = await t.mk('rina', 'manager');
  const s1 = await t.auth.login({ username: 'rina', password: 'Correct-Horse-9', ip: '4.4.4.1' });
  const s2 = await t.auth.login({ username: 'rina', password: 'Correct-Horse-9', ip: '4.4.4.2' });
  const { session } = await t.auth.authenticateEmployee(s1.token);
  await t.auth.logoutSession(session._id);
  await assert.rejects(() => t.auth.authenticateEmployee(s1.token), /ended/);
  assert.ok(await t.auth.authenticateEmployee(s2.token)); // the other device is unaffected
  await t.auth.changeOwnPassword({ user: u, currentPassword: 'Correct-Horse-9', newPassword: 'Blue-Tiger-4242', confirmPassword: 'Blue-Tiger-4242' });
  await assert.rejects(() => t.auth.authenticateEmployee(s2.token), /ended/);
  await assert.rejects(() => t.auth.login({ username: 'rina', password: 'Correct-Horse-9', ip: '4.4.4.3' }), /Invalid/);
  assert.ok((await t.auth.login({ username: 'rina', password: 'Blue-Tiger-4242', ip: '4.4.4.4' })).token);
  await t.done();
});
