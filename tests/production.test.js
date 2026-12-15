import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../services/productionMath.js';
import { parseRows } from '../services/migrationParse.js';
import { buildTrendRows } from '../services/reportMath.js';

const line = (category, amount, paidAmount = 0) => ({ category, amount, paidAmount, vendorName: 'V' });

test('job totals: every cost is summed, paid and due are separate, binding and cutting stay separate', () => {
  const j = summarize({ status: 'open', plannedCopies: 1000, lines: [line('paper', 50000, 50000), line('printing', 30000, 10000), line('cutting', 2000), line('binding', 18000)] });
  assert.equal(j.totalCost, 100000);
  assert.equal(j.paidTotal, 60000);
  assert.equal(j.dueTotal, 40000);
  assert.equal(j.expectedUnitCost, 100);
  assert.deepEqual(j.byCategory.map((c) => [c.category, c.amount]).sort(), [['binding', 18000], ['cutting', 2000], ['paper', 50000], ['printing', 30000]]);
});

test('finished job reports wasted copies', () => {
  const j = summarize({ status: 'completed', plannedCopies: 1000, goodCopies: 960, lines: [line('paper', 96000, 96000)] });
  assert.equal(j.wastedCopies, 40);
  assert.equal(j.expectedUnitCost, null);
});

test('customer dues import: good rows pass, every bad row is named by its line', () => {
  const { ok, errors } = parseRows('customer_dues', [
    { Name: 'Rahim Store', Phone: '01711111111', Due: '1,500' },
    { name: 'X', phone: '01711111112', due: 5 },
    { name: 'Karim', phone: '123', due: 5 },
    { name: 'Salma', phone: '01711111113', due: 0 },
    { name: 'Rahim Store', phone: '+8801711111111', due: 10 },
  ]);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].due, 1500);
  assert.deepEqual(errors.map((e) => e.line), [3, 4, 5, 6]);
});

test('supplier balances may be negative (they owe us / paid in advance)', () => {
  const { ok, errors } = parseRows('supplier_balances', [{ name: 'Paper House', balance: '25000' }, { name: 'Binder', balance: '-4000' }]);
  assert.equal(errors.length, 0);
  assert.deepEqual(ok.map((r) => r.balance), [25000, -4000]);
});

test('sales history needs a real month and rejects duplicates', () => {
  const { ok, errors } = parseRows('sales_history', [{ month: '2025-03', amount: 90000 }, { month: '2025-13', amount: 1 }, { month: '2025-03', amount: 5 }]);
  assert.equal(ok.length, 1);
  assert.equal(errors.length, 2);
});

test('delivery charges collected count as income in the profit history', () => {
  const [r] = buildTrendRows({ sales: [{ _id: '2026-10', invoices: 1, gross: 1000, discounts: 0, shipping: 60, soldCost: 600 }], expenses: [{ _id: '2026-10', amount: 100 }] });
  assert.equal(r.deliveryIncome, 60);
  assert.equal(r.operatingProfit, 360); // 1000 - 600 + 60 - 100
});
