export const AGING_BUCKETS = ['0-30', '31-60', '61-90', '90+'];
export const agingBucket = (days) => (days <= 30 ? '0-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+');
export const ageInDays = (from, now = new Date()) => Math.max(0, Math.floor((now - new Date(from)) / 86400000));

import { round2 } from './financeMath.js';

/**
 * Joins per-period totals into history rows (day, month or year).
 * purchaseCost is stock bought in the period: it is NOT a profit deduction (it becomes COGS when the books are sold).
 * ownerWithdrawals are money the owner took out: NOT a business expense, so operating profit ignores them.
 */
export function buildTrendRows({ sales = [], returns = [], expenses = [], withdrawals = [], purchases = [] }) {
  const idx = (rows) => new Map(rows.map((r) => [r._id, r]));
  const S = idx(sales); const R = idx(returns); const E = idx(expenses); const W = idx(withdrawals); const P = idx(purchases);
  const periods = [...new Set([...S.keys(), ...R.keys(), ...E.keys(), ...W.keys(), ...P.keys()])].sort();
  return periods.map((p) => {
    const s = S.get(p) || {}; const r = R.get(p) || {};
    const netSales = round2((s.gross || 0) - (s.discounts || 0) - (r.value || 0));
    const cogs = round2((s.soldCost || 0) - (r.costRestored || 0));
    const grossProfit = round2(netSales - cogs);
    const expenseTotal = round2(E.get(p)?.amount || 0);
    const deliveryIncome = round2(s.shipping || 0);
    const operatingProfit = round2(grossProfit + deliveryIncome - expenseTotal);
    const ownerWithdrawals = round2(W.get(p)?.amount || 0);
    return {
      period: p, invoices: s.invoices || 0, grossSales: round2(s.gross || 0), discounts: round2(s.discounts || 0), returns: round2(r.value || 0),
      netSales, cogs, grossProfit, deliveryIncome, expenses: expenseTotal, operatingProfit,
      ownerWithdrawals, profitAfterWithdrawals: round2(operatingProfit - ownerWithdrawals), purchaseCost: round2(P.get(p)?.amount || 0),
    };
  });
}
