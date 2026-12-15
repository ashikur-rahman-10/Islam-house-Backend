import test from 'node:test';
import assert from 'node:assert/strict';
import {
  P, ROLES, PERMISSION_CATALOG, ALL_ASSIGNABLE, BUILT_IN_TEMPLATES, ROLE_PERMISSIONS,
  checkPermissionGrant, deriveOverrides, getEffectivePermissions, hasPermission,
} from '../config/permissions.js';

const superU = { _id: 's', role: ROLES.SUPER_ADMIN, permissions: [] };
const admin = { _id: 'a', role: ROLES.ADMIN, permissions: [] };
const sales = { _id: 'e', role: ROLES.SALES_EXECUTIVE, permissions: [] };
const sales2 = { _id: 'e2', role: ROLES.SALES_EXECUTIVE, permissions: [] };

test('every catalog key is a real permission and appears once', () => {
  const real = new Set(Object.values(P));
  assert.equal(new Set(ALL_ASSIGNABLE).size, ALL_ASSIGNABLE.length);
  for (const k of ALL_ASSIGNABLE) assert.ok(real.has(k), k);
});

test('built-in templates only contain assignable permissions', () => {
  assert.ok(BUILT_IN_TEMPLATES.length >= 4);
  for (const t of BUILT_IN_TEMPLATES) for (const p of t.permissions) assert.ok(ALL_ASSIGNABLE.includes(p), `${t.id} ${p}`);
});

test('extra grants add and denials remove from the role set', () => {
  const u = { role: ROLES.SALES_EXECUTIVE, permissions: [P.STOCK_ADJUST], deniedPermissions: [P.POS_SELL] };
  const eff = getEffectivePermissions(u);
  assert.ok(eff.includes(P.STOCK_ADJUST));
  assert.ok(!eff.includes(P.POS_SELL));
  assert.ok(!hasPermission(u, P.POS_SELL));
});

test('super admin cannot be reduced by denials', () => {
  assert.deepEqual(getEffectivePermissions({ role: ROLES.SUPER_ADMIN, deniedPermissions: [P.POS_SELL] }), ['*']);
});

test('deriveOverrides round-trips to the desired effective list', () => {
  const desired = [...ROLE_PERMISSIONS[ROLES.SALES_EXECUTIVE].filter((p) => p !== P.POS_SELL), P.STOCK_VIEW];
  const o = deriveOverrides(ROLES.SALES_EXECUTIVE, desired);
  const eff = getEffectivePermissions({ role: ROLES.SALES_EXECUTIVE, ...o });
  assert.deepEqual([...eff].sort(), [...new Set(desired)].sort());
});

test('super admin may grant a normal permission to an employee', () => {
  const r = checkPermissionGrant({ actor: superU, target: sales, desired: [...getEffectivePermissions(sales), P.STOCK_ADJUST] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, [P.STOCK_ADJUST]);
});

test('nobody can change their own permissions', () => {
  const r = checkPermissionGrant({ actor: admin, target: admin, desired: [] });
  assert.equal(r.ok, false); assert.equal(r.status, 403);
});

test('an admin cannot grant a permission they do not hold', () => {
  const limited = { _id: 'm', role: ROLES.SALES_EXECUTIVE, permissions: [P.EMPLOYEES_MANAGE] };
  const r = checkPermissionGrant({ actor: limited, target: sales2, desired: [...getEffectivePermissions(sales2), P.PROFIT_VIEW] });
  assert.equal(r.ok, false); assert.match(r.error, /do not have it/);
});

test('super-only permissions can never be granted by an admin', () => {
  for (const p of [P.FEATURES_MANAGE, P.ROLES_MANAGE]) {
    const r = checkPermissionGrant({ actor: admin, target: sales, desired: [...getEffectivePermissions(sales), p] });
    assert.equal(r.ok, false, p);
  }
  const r2 = checkPermissionGrant({ actor: admin, target: sales, desired: [...getEffectivePermissions(sales), P.EMPLOYEES_MANAGE] });
  assert.equal(r2.ok, false);
});

test('only super admin may edit an admin; super admin is never editable', () => {
  assert.equal(checkPermissionGrant({ actor: admin, target: { _id: 'a2', role: ROLES.ADMIN, permissions: [] }, desired: [] }).ok, false);
  assert.equal(checkPermissionGrant({ actor: superU, target: { _id: 's2', role: ROLES.SUPER_ADMIN }, desired: [] }).ok, false);
});

test('unknown or wildcard permissions are rejected', () => {
  assert.equal(checkPermissionGrant({ actor: superU, target: sales, desired: ['*'] }).ok, false);
  assert.equal(checkPermissionGrant({ actor: superU, target: sales, desired: ['made.up'] }).ok, false);
});

test('removing permissions is allowed and reported', () => {
  const r = checkPermissionGrant({ actor: admin, target: sales, desired: [] });
  assert.equal(r.ok, true);
  assert.ok(r.removed.length > 0);
});
