import test from 'node:test';
import assert from 'node:assert/strict';
import { P, hasPermission, getEffectivePermissions } from '../config/permissions.js';

const u = (role, permissions = []) => ({ role, permissions });

test('super admin can do everything', () => {
  assert.ok(hasPermission(u('super_admin'), P.STOCK_ADJUST));
  assert.ok(hasPermission(u('super_admin'), 'anything.at.all'));
});

test('sales executive cannot adjust stock, manage expenses or see profit', () => {
  const se = u('sales_executive');
  assert.ok(hasPermission(se, P.POS_SELL));
  assert.ok(!hasPermission(se, P.STOCK_ADJUST));
  assert.ok(!hasPermission(se, P.EXPENSES_MANAGE));
  assert.ok(!hasPermission(se, P.PROFIT_VIEW));
  assert.ok(!hasPermission(se, P.SALES_VIEW_ALL));
});

test('warehouse manager manages stock but not money or POS', () => {
  const wm = u('warehouse_manager');
  assert.ok(hasPermission(wm, P.STOCK_ADJUST));
  assert.ok(!hasPermission(wm, P.POS_SELL));
  assert.ok(!hasPermission(wm, P.PAYMENTS_COLLECT));
  assert.ok(!hasPermission(wm, P.EXPENSES_VIEW));
});

test('accountant manages money but cannot adjust stock', () => {
  const ac = u('accountant');
  assert.ok(hasPermission(ac, P.EXPENSES_MANAGE));
  assert.ok(hasPermission(ac, P.PROFIT_VIEW));
  assert.ok(!hasPermission(ac, P.STOCK_ADJUST));
  assert.ok(!hasPermission(ac, P.SETTINGS_MANAGE));
});

test('customers have no staff permissions', () => {
  assert.deepEqual(getEffectivePermissions(u('customer')), []);
});

test('extra per-user permissions are added on top of the role', () => {
  const se = u('sales_executive', [P.SALES_VIEW_ALL]);
  assert.ok(hasPermission(se, P.SALES_VIEW_ALL));
});

// ---- authorize() middleware behaviour (what the HTTP layer enforces) ----
import { authorize, requireStaff } from '../middleware/authorize.js';

const run = (mw, user) => { let out; mw({ user }, {}, (e) => { out = e; }); return out; };

test('authorize: no user -> 401, wrong role -> 403, right role -> allowed', () => {
  assert.equal(run(authorize(P.STOCK_ADJUST), undefined).status, 401);
  assert.equal(run(authorize(P.STOCK_ADJUST), u('sales_executive')).status, 403);
  assert.equal(run(authorize(P.STOCK_ADJUST), u('customer')).status, 403);
  assert.equal(run(authorize(P.STOCK_ADJUST), u('warehouse_manager')), undefined);
  assert.equal(run(authorize(P.PROFIT_VIEW), u('warehouse_manager')).status, 403);
  assert.equal(run(authorize(P.PROFIT_VIEW), u('accountant')), undefined);
});

test('authorize accepts ANY of several permissions; requireStaff blocks customers', () => {
  assert.equal(run(authorize(P.POS_SELL, P.STOCK_VIEW), u('warehouse_manager')), undefined);
  assert.equal(run(requireStaff, u('customer')).status, 403);
  assert.equal(run(requireStaff, u('accountant')), undefined);
});
