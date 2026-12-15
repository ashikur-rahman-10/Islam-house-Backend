import { getCollections } from '../config/db.js';
import { allowedWidgets, sanitizeLayout, WIDGETS } from '../config/dashboardWidgets.js';
import * as rep from './reportService.js';
import { balances } from './accountService.js';
import { lowStock } from './inventoryService.js';
import { dhakaRange, monthStartDhaka, todayDhaka } from '../utils/dateRange.js';


const PERIOD_WIDGETS = ['salesMonth', 'profitMonth'];

/** Computes ONLY the widgets this person may see and has chosen, so restricted numbers are never even queried. */
export async function dashboardFor(user, period = {}) {
  const { users } = getCollections();
  const me = await users.findOne({ _id: user._id }, { projection: { dashboardLayout: 1 } });
  let layout = sanitizeLayout(user, me?.dashboardLayout);
  // today's sales is always shown first (for anyone allowed to see sales), so nobody has to look for it
  if (allowedWidgets(user).some((w) => w.id === 'salesToday')) layout = ['salesToday', ...layout.filter((id) => id !== 'salesToday')];
  const today = todayDhaka();
  // the "period" widgets follow the chosen dates (default: this month up to today); the "today" widgets always mean today
  const pFrom = period.from || monthStartDhaka(); const pTo = period.to || today;
  const need = new Set(layout);
  const run = {};
  const todayR = Object.values(dhakaRange(today, today)); const monthR = Object.values(dhakaRange(pFrom, pTo));

  if (need.has('salesToday')) run.salesToday = rep.salesSummary(...todayR);
  if (need.has('salesMonth')) run.salesMonth = rep.salesSummary(...monthR);
  if (need.has('mySalesToday')) run.mySalesToday = rep.salesSummary(...todayR, user._id);
  if (need.has('collectionsToday')) run.collectionsToday = rep.collectionsReport({ from: today, to: today });
  if (need.has('expensesToday')) run.expensesToday = rep.expensesReport({ from: today, to: today });
  if (need.has('profitMonth')) run.profitMonth = rep.profitLoss({ from: pFrom, to: pTo });
  if (need.has('customerDue') || need.has('supplierDue')) run.due = rep.duesReport();
  if (need.has('lowStock')) run.lowStock = lowStock();
  if (need.has('cashBank')) run.cashBank = balances();
  const keys = Object.keys(run);
  const done = Object.fromEntries(await Promise.all(keys.map(async (k) => [k, await run[k]])));

  const value = {
    salesToday: () => ({ value: done.salesToday.net, kind: 'money', hint: `${done.salesToday.invoices} invoices` }),
    salesMonth: () => ({ value: done.salesMonth.net, kind: 'money', hint: `${done.salesMonth.invoices} invoices` }),
    mySalesToday: () => ({ value: done.mySalesToday.net, kind: 'money', hint: `${done.mySalesToday.invoices} invoices` }),
    collectionsToday: () => ({ value: done.collectionsToday.summary.netCollections, kind: 'money' }),
    expensesToday: () => ({ value: done.expensesToday.summary.total, kind: 'money' }),
    profitMonth: () => ({ value: done.profitMonth.summary.operatingProfit, kind: 'money', hint: 'Estimated, basic P&L' }),
    customerDue: () => ({ value: done.due.summary.customerDue, kind: 'money' }),
    supplierDue: () => ({ value: done.due.summary.supplierOutstanding, kind: 'money', ...(done.due.summary.supplierAdvance > 0 && { hint: `Plus ${done.due.summary.supplierAdvance} paid in advance` }) }),
    lowStock: () => ({ value: done.lowStock.length, kind: 'count', link: '/admin/inventory' }),
    cashBank: () => ({ value: done.cashBank.reduce((t, a) => t + (a.balance || 0), 0), kind: 'money', items: done.cashBank.map((a) => ({ name: a.name, balance: a.balance })) }),
  };
  const label = Object.fromEntries(WIDGETS.map((w) => [w.id, w.label]));
  return {
    period: { from: pFrom, to: pTo },
    widgets: layout.map((id) => ({ id, label: label[id], ...(PERIOD_WIDGETS.includes(id) && { period: true }), ...value[id]() })),
    available: allowedWidgets(user).map(({ id, label: l }) => ({ id, label: l })),
    layout,
  };
}

export async function saveLayout(user, ids) {
  const layout = sanitizeLayout(user, ids);
  await getCollections().users.updateOne({ _id: user._id }, { $set: { dashboardLayout: layout } });
  return layout;
}
