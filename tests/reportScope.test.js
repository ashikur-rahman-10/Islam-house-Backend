import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveSalesScope, employeeFilter, redactKeys } from '../config/reportScope.js';
import { allowedWidgets, sanitizeLayout, WIDGETS } from '../config/dashboardWidgets.js';
import { ROLES } from '../config/permissions.js';

const sales = { _id: 'e1', role: ROLES.SALES_EXECUTIVE };
const lead = { _id: 'e2', role: ROLES.SALES_EXECUTIVE, permissions: ['reports.teamSales'], teamId: 'dhaka' };
const leadNoTeam = { ...lead, teamId: null };
const acct = { _id: 'a1', role: ROLES.ACCOUNTANT };
const admin = { _id: 'ad', role: ROLES.ADMIN };
const wh = { _id: 'w', role: ROLES.WAREHOUSE_MANAGER };

test('scope levels: own, team, all, overall, none', () => {
  assert.equal(resolveSalesScope(sales), 'own');
  assert.equal(resolveSalesScope(lead), 'team');
  assert.equal(resolveSalesScope(leadNoTeam), 'own'); // team permission without a team falls back to own sales
  assert.equal(resolveSalesScope({ _id: 'x', role: ROLES.SALES_EXECUTIVE, permissions: ['reports.sales'] }), 'all');
  assert.equal(resolveSalesScope(acct), 'overall');
  assert.equal(resolveSalesScope(admin), 'overall');
  assert.equal(resolveSalesScope(wh), 'none');
});

test('own scope ignores a requested employee: nobody can peek at colleagues', () => {
  const f = employeeFilter({ scope: 'own', user: sales, requested: 'someone-else' });
  assert.deepEqual(f, { ok: true, employeeIds: ['e1'] });
});

test('team scope: whole team by default, a teammate on request, a stranger refused', () => {
  const team = ['e2', 'e3', 'e4'];
  assert.deepEqual(employeeFilter({ scope: 'team', user: lead, teamMemberIds: team }).employeeIds, team);
  assert.deepEqual(employeeFilter({ scope: 'team', user: lead, requested: 'e3', teamMemberIds: team }).employeeIds, ['e3']);
  const bad = employeeFilter({ scope: 'team', user: lead, requested: 'outsider', teamMemberIds: team });
  assert.equal(bad.ok, false); assert.equal(bad.status, 403);
});

test('all / overall scope: no filter unless one employee is requested; none is refused', () => {
  assert.equal(employeeFilter({ scope: 'all', user: admin }).employeeIds, undefined);
  assert.deepEqual(employeeFilter({ scope: 'overall', user: admin, requested: 'e1' }).employeeIds, ['e1']);
  assert.equal(employeeFilter({ scope: 'none', user: wh }).ok, false);
});

test('cost and profit fields are removed everywhere, even deep inside tables', () => {
  const out = redactKeys({ summary: { netSales: 10, cogs: 4, grossProfit: 6 }, tables: { rows: [{ title: 'A', soldCost: 3, profit: 2, qty: 1 }] } });
  assert.deepEqual(out, { summary: { netSales: 10 }, tables: { rows: [{ title: 'A', qty: 1 }] } });
  const d = new Date(); assert.equal(redactKeys({ d }).d, d);
});

test('widgets: each role sees only what it may', () => {
  const ids = (u) => allowedWidgets(u).map((w) => w.id);
  assert.deepEqual(ids(sales), ['mySalesToday']);
  assert.ok(!ids(sales).includes('cashBank') && !ids(sales).includes('profitMonth'));
  assert.ok(ids(acct).includes('cashBank') && ids(acct).includes('profitMonth'));
  assert.ok(!ids(wh).includes('salesToday') && ids(wh).includes('lowStock'));
  assert.equal(ids({ role: ROLES.SUPER_ADMIN }).length, WIDGETS.length);
});

test('a saved layout can never add a forbidden widget, and duplicates/unknown ids are dropped', () => {
  assert.deepEqual(sanitizeLayout(sales, ['cashBank', 'profitMonth', 'mySalesToday', 'mySalesToday', 'nope']), ['mySalesToday']);
  assert.deepEqual(sanitizeLayout(acct, ['customerDue', 'salesToday']), ['customerDue', 'salesToday']);
  assert.ok(sanitizeLayout(acct, []).length > 3); // empty -> sensible default
});

test('sales are counted by invoice date and collections by payment date (separate widgets)', () => {
  const labels = WIDGETS.map((w) => w.label).join('|');
  assert.match(labels, /by invoice date/); assert.match(labels, /by payment date/);
});
