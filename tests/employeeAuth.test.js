import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, passwordProblems, generateTempPassword } from '../utils/password.js';
import { signJwt, verifyJwt, isEmployeeToken } from '../utils/jwt.js';
import { LIMITS, blockState, normalizeUsername, usernameProblem, statusChangeProblem, passwordResetProblem, toEmployeeView, employeeSnapshot } from '../config/employeeAuth.js';
import { ROLES, STAFF_ROLES, P, hasPermission, getEffectivePermissions } from '../config/permissions.js';

const SECRET = 'x'.repeat(40);

test('passwords are hashed, salted, and verified; the plain password is never in the hash', async () => {
  const a = await hashPassword('Correct-Horse-9'); const b = await hashPassword('Correct-Horse-9');
  assert.notEqual(a, b); // random salt
  assert.ok(a.startsWith('scrypt$')); assert.ok(!a.includes('Correct-Horse-9'));
  assert.equal(await verifyPassword('Correct-Horse-9', a), true);
  assert.equal(await verifyPassword('correct-horse-9', a), false);
  assert.equal(await verifyPassword('anything', 'not-a-hash'), false);
  assert.equal(await verifyPassword('anything', undefined), false);
});

test('password rules are enforced on the server', () => {
  assert.ok(passwordProblems('1234').length > 0);
  assert.ok(passwordProblems('password').length > 0);
  assert.ok(passwordProblems('aaaaaaaaaa').length > 0);
  assert.ok(passwordProblems('ashik1990-ok', { username: 'ashik1990' }).length > 0); // contains username
  assert.deepEqual(passwordProblems('Blue-Tiger-42', { username: 'ashik1990' }), []);
  assert.ok(passwordProblems('x'.repeat(200)).length > 0);
  assert.equal(generateTempPassword().length, 12);
  assert.deepEqual(passwordProblems(generateTempPassword()), []);
});

test('employee token: valid, then rejected when expired, tampered, wrong secret, wrong audience, or alg none', () => {
  const now = 1_800_000_000_000;
  const t = signJwt({ sub: 'u1', sid: 's1', tv: 0 }, { secret: SECRET, expiresInSec: 3600, now });
  assert.equal(verifyJwt(t, { secret: SECRET, now: now + 1000 }).sub, 'u1');
  assert.throws(() => verifyJwt(t, { secret: SECRET, now: now + 3601_000 }), /expired/);
  assert.throws(() => verifyJwt(t, { secret: 'y'.repeat(40), now }), /signature/);
  assert.throws(() => verifyJwt(t, { secret: SECRET, audience: 'other', now }), /wrong token/);
  const [h, p, s] = t.split('.');
  const forgedBody = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 'admin' })).toString('base64url');
  assert.throws(() => verifyJwt(`${h}.${forgedBody}.${s}`, { secret: SECRET, now }), /signature/);
  const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${p}.`;
  assert.throws(() => verifyJwt(none, { secret: SECRET, now }), /algorithm|malformed/);
  assert.throws(() => signJwt({ sub: 'u' }, { secret: 'short', expiresInSec: 10 }), /32/);
});

test('employee tokens and Firebase tokens are told apart', () => {
  const t = signJwt({ sub: 'u1' }, { secret: SECRET, expiresInSec: 60 });
  assert.equal(isEmployeeToken(t), true);
  const firebaseLike = `${Buffer.from('{"alg":"RS256"}').toString('base64url')}.${Buffer.from('{"iss":"https://securetoken.google.com/proj"}').toString('base64url')}.sig`;
  assert.equal(isEmployeeToken(firebaseLike), false);
  assert.equal(isEmployeeToken('garbage'), false);
  assert.equal(isEmployeeToken(undefined), false);
});

test('login throttling: blocks at the limit, frees itself when the window ends', () => {
  const now = Date.now();
  assert.equal(blockState(null, LIMITS.user, now).blocked, false);
  assert.equal(blockState({ count: 4, resetAt: new Date(now + 60000) }, LIMITS.user, now).blocked, false);
  const b = blockState({ count: 5, resetAt: new Date(now + 90000) }, LIMITS.user, now);
  assert.equal(b.blocked, true); assert.equal(b.retryAfterSec, 90);
  assert.equal(blockState({ count: 99, resetAt: new Date(now - 1) }, LIMITS.user, now).blocked, false);
});

test('usernames: normalised and validated', () => {
  assert.equal(normalizeUsername('  Ashik1990 '), 'ashik1990');
  assert.equal(usernameProblem('ashik1990'), null);
  for (const bad of ['ab', 'has space', '-start', 'a'.repeat(31), 'বাংলা', 'x@y.com']) assert.ok(usernameProblem(bad), bad);
});

test('new roles exist and carry sensible rights', () => {
  for (const r of ['manager', 'cashier', 'staff']) assert.ok(STAFF_ROLES.includes(r));
  const cashier = { role: ROLES.CASHIER }; const manager = { role: ROLES.MANAGER }; const staff = { role: ROLES.STAFF };
  assert.ok(hasPermission(cashier, P.POS_SELL));
  for (const p of [P.EMPLOYEES_MANAGE, P.SETTINGS_MANAGE, P.PROFIT_VIEW, P.STOCK_ADJUST, P.FEATURES_MANAGE]) assert.ok(!hasPermission(cashier, p), p);
  assert.ok(hasPermission(manager, P.STOCK_ADJUST) && hasPermission(manager, P.ORDERS_MANAGE) && hasPermission(manager, P.REPORTS_SALES));
  for (const p of [P.EMPLOYEES_MANAGE, P.SETTINGS_MANAGE, P.PROFIT_VIEW, P.FEATURES_MANAGE]) assert.ok(!hasPermission(manager, p), p);
  assert.deepEqual(getEffectivePermissions(staff), [P.BOOKS_VIEW]);
  assert.deepEqual(getEffectivePermissions({ role: ROLES.CUSTOMER }), []); // a customer never gets employee rights
  assert.ok(!hasPermission({ role: ROLES.CUSTOMER, permissions: [] }, P.POS_SELL));
});

test('deactivation rules: not yourself, admins only by Super Admin, never the last Super Admin', () => {
  const sa = { _id: 'sa', role: ROLES.SUPER_ADMIN }; const ad = { _id: 'ad', role: ROLES.ADMIN }; const cash = { _id: 'c', role: ROLES.CASHIER };
  assert.match(statusChangeProblem({ actor: sa, target: sa, active: false, otherActiveSuperAdmins: 2 }), /own/);
  assert.match(statusChangeProblem({ actor: ad, target: sa, active: false, otherActiveSuperAdmins: 2 }), /Only Super Admin/);
  assert.match(statusChangeProblem({ actor: ad, target: { _id: 'ad2', role: ROLES.ADMIN }, active: false, otherActiveSuperAdmins: 2 }), /Only Super Admin/);
  assert.match(statusChangeProblem({ actor: { _id: 'sa2', role: ROLES.SUPER_ADMIN }, target: sa, active: false, otherActiveSuperAdmins: 0 }), /At least one/);
  assert.equal(statusChangeProblem({ actor: sa, target: cash, active: false, otherActiveSuperAdmins: 0 }), null);
  assert.equal(statusChangeProblem({ actor: ad, target: cash, active: false, otherActiveSuperAdmins: 1 }), null);
  assert.equal(statusChangeProblem({ actor: sa, target: cash, active: true, otherActiveSuperAdmins: 0 }), null);
});

test('password reset rules', () => {
  const sa = { _id: 'sa', role: ROLES.SUPER_ADMIN }; const ad = { _id: 'ad', role: ROLES.ADMIN }; const cash = { _id: 'c', role: ROLES.CASHIER };
  assert.ok(passwordResetProblem({ actor: sa, target: sa }));
  assert.ok(passwordResetProblem({ actor: ad, target: sa }));
  assert.equal(passwordResetProblem({ actor: ad, target: cash }), null);
  assert.equal(passwordResetProblem({ actor: sa, target: ad }), null);
});

test('what the API shows about an employee never contains secrets', () => {
  const v = toEmployeeView({ _id: 'e', name: 'Ashik', username: 'ashik1990', passwordHash: 'scrypt$secret', tokenVersion: 7, role: ROLES.CASHIER, status: 'active', firebaseUid: 'uid123' });
  const text = JSON.stringify(v);
  assert.ok(!/passwordHash|scrypt|tokenVersion|firebaseUid|secret/.test(text));
  assert.equal(v.isActive, true); assert.equal(v.hasPasswordLogin, true);
});

test('employee snapshot keeps who did it as they were at the time', () => {
  const snap = employeeSnapshot({ _id: 'e1', name: 'Ashik', username: 'ashik1990', role: 'cashier', passwordHash: 'x' });
  assert.deepEqual(snap, { employeeId: 'e1', name: 'Ashik', username: 'ashik1990', role: 'cashier' });
  assert.equal(employeeSnapshot(null), null);
});
