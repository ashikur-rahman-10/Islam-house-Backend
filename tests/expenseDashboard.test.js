import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCategory, DEFAULT_EXPENSE_CATEGORIES } from '../config/expenseCategories.js';
import { cardOn, DASH_CARDS, DASH_CARD_IDS } from '../config/dashboardCards.js';
import { BUILT_IN_TEMPLATES, ALL_ASSIGNABLE, P, hasPermission } from '../config/permissions.js';

test('expense category names are tidied and protected', () => {
  assert.equal(normalizeCategory('  Office   Tea '), 'office tea');
  assert.equal(normalizeCategory('x'), null);
  assert.equal(normalizeCategory('a'.repeat(31)), null);
  assert.equal(normalizeCategory('Owner Withdrawal'), null);
  assert.ok(DEFAULT_EXPENSE_CATEGORIES.includes('rent'));
});

test('adding categories is its own permission, held by Admin but not by Manager or Sales Executive', () => {
  assert.ok(ALL_ASSIGNABLE.includes(P.EXPENSE_CATEGORIES));
  assert.equal(hasPermission({ role: 'admin' }, P.EXPENSE_CATEGORIES), true);
  assert.equal(hasPermission({ role: 'manager' }, P.EXPENSE_CATEGORIES), false);
  assert.equal(hasPermission({ role: 'sales_executive' }, P.EXPENSE_CATEGORIES), false);
});

test('presets are exactly Super Admin, Admin, Manager, Sales Executive', () => {
  assert.deepEqual(BUILT_IN_TEMPLATES.map((t) => t.name), ['Super Admin', 'Admin', 'Manager', 'Sales Executive']);
  assert.equal(BUILT_IN_TEMPLATES[0].permissions.length, ALL_ASSIGNABLE.length);
});

test('dashboard cards: automatic unless a list is set; every card lists real permissions', () => {
  assert.equal(cardOn({}, 'sold'), true);
  assert.equal(cardOn({ dashboardCards: null }, 'sold'), true);
  assert.equal(cardOn({ dashboardCards: ['net'] }, 'sold'), false);
  assert.equal(cardOn({ dashboardCards: ['net'] }, 'net'), true);
  assert.equal(cardOn({ dashboardCards: [] }, 'net'), false);
  assert.equal(new Set(DASH_CARD_IDS).size, DASH_CARDS.length);
  for (const c of DASH_CARDS) for (const p of c.needs) assert.ok(Object.values(P).includes(p), `${c.id} ${p}`);
});
