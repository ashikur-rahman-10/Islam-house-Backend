import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrendRows } from '../services/reportMath.js';

test('history rows: sales, profit, expenses, purchases and owner withdrawals per period', () => {
  const rows = buildTrendRows({
    sales: [{ _id: '2026-10', invoices: 10, gross: 1000, discounts: 100, soldCost: 500 }],
    returns: [{ _id: '2026-10', value: 100, costRestored: 50 }],
    expenses: [{ _id: '2026-10', amount: 100 }],
    withdrawals: [{ _id: '2026-10', amount: 200 }],
    purchases: [{ _id: '2026-10', amount: 800 }],
  });
  assert.equal(rows.length, 1);
  const r = rows[0];
  assert.equal(r.netSales, 800);              // 1000 - 100 discounts - 100 returns
  assert.equal(r.cogs, 450);                  // 500 sold cost - 50 cost of sellable returns
  assert.equal(r.grossProfit, 350);
  assert.equal(r.operatingProfit, 250);       // 350 - 100 expenses; withdrawals and purchases do NOT reduce it
  assert.equal(r.ownerWithdrawals, 200);
  assert.equal(r.profitAfterWithdrawals, 50);
  assert.equal(r.purchaseCost, 800);
});

test('periods with only purchases / expenses / withdrawals still appear, sorted oldest first', () => {
  const rows = buildTrendRows({
    sales: [{ _id: '2026-03', invoices: 1, gross: 100, discounts: 0, soldCost: 60 }],
    purchases: [{ _id: '2026-01', amount: 5000 }],
    withdrawals: [{ _id: '2026-02', amount: 300 }],
    expenses: [{ _id: '2026-02', amount: 40 }],
  });
  assert.deepEqual(rows.map((r) => r.period), ['2026-01', '2026-02', '2026-03']);
  assert.equal(rows[0].purchaseCost, 5000);
  assert.equal(rows[0].operatingProfit, 0);
  assert.equal(rows[1].operatingProfit, -40);
  assert.equal(rows[1].profitAfterWithdrawals, -340);
  assert.equal(rows[2].grossProfit, 40);
});
