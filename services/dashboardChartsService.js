import { getCollections } from '../config/db.js';
import { allowedCharts } from '../config/dashboardBoard.js';
import * as rep from './reportService.js';
import { lowStock } from './inventoryService.js';
import { dhakaRange, monthStartDhaka, todayDhaka } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';

const DAY = 86400000;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const lastDays = (today, n) => Array.from({ length: n }, (_, i) => addDays(today, i - n + 1));
export const lastMonths = (today, n) => Array.from({ length: n }, (_, i) => {
  const d = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 - (n - 1 - i), 1));
  return d.toISOString().slice(0, 7);
});

/** Only the asked-for charts this person may see are queried. days = period of the sales charts. */
export async function dashboardCharts(user, { ids = [], days = 30 } = {}) {
  const allowed = allowedCharts(user);
  const want = ids.filter((id) => allowed.includes(id));
  const { sales, orders } = getCollections();
  const today = todayDhaka();
  const dayList = lastDays(today, days);
  const inPeriod = () => { const { start, end } = dhakaRange(dayList[0], today); return { finalizedAt: { $gte: start, $lt: end } }; };

  const build = {
    salesTrend: async () => {
      const r = await rep.trendReport({ from: dayList[0], to: today, granularity: 'day' });
      const by = new Map(r.tables.daily.map((x) => [x.period, x]));
      return dayList.map((d) => ({ period: d, sales: by.get(d)?.netSales || 0, invoices: by.get(d)?.invoices || 0 }));
    },
    salesExpense: async () => {
      const months = lastMonths(today, 6);
      const r = await rep.trendReport({ from: `${months[0]}-01`, to: today, granularity: 'month' });
      const by = new Map(r.tables.monthly.map((x) => [x.period, x]));
      return months.map((m) => ({ period: m, sales: by.get(m)?.netSales || 0, expenses: by.get(m)?.expenses || 0 }));
    },
    topBooks: async () => (await sales.aggregate([
      { $match: inPeriod() }, { $unwind: '$items' },
      { $group: { _id: '$items.bookId', title: { $first: '$items.titleSnapshot' }, qty: { $sum: '$items.quantity' }, amount: { $sum: '$items.lineTotal' } } },
      { $sort: { qty: -1 } }, { $limit: 8 },
    ]).toArray()).map((x) => ({ name: x.title, value: x.qty, amount: round2(x.amount) })),
    salesSource: async () => (await sales.aggregate([
      { $match: inPeriod() },
      { $group: { _id: { $ifNull: ['$source', { $cond: [{ $eq: ['$saleChannel', 'online'] }, 'website', 'shop'] }] }, invoices: { $sum: 1 }, amount: { $sum: '$grandTotal' } } },
      { $sort: { amount: -1 } },
    ]).toArray()).map((x) => ({ name: x._id, value: round2(x.amount), invoices: x.invoices })),
    expenseMix: async () => (await rep.expensesReport({ from: monthStartDhaka(), to: today })).tables.byCategory
      .map((x) => ({ name: x.category, value: x.amount })),
    topDues: async () => (await rep.duesReport()).tables.customers.slice(0, 6)
      .map((c) => ({ name: c.name || c.phone || '-', value: c.due, note: c.phone })),
    lowStockList: async () => (await lowStock()).slice(0, 8)
      .map((b) => ({ name: b.title, value: b.available, reorderLevel: b.reorderLevel ?? 0 })),
    recentInvoices: async () => (await sales.find({ finalizedAt: { $ne: null } }, { projection: { invoiceNumber: 1, grandTotal: 1, dueAmount: 1, finalizedAt: 1, customerSnapshot: 1 } })
      .sort({ finalizedAt: -1 }).limit(8).toArray())
      .map((s) => ({ number: s.invoiceNumber, name: s.customerSnapshot?.name || '', value: s.grandTotal, due: s.dueAmount })),
    pendingOrders: async () => (await orders.find({ orderStatus: 'placed' }).sort({ createdAt: -1 }).limit(8).toArray())
      .map((o) => ({ id: o._id, number: o.orderNumber, value: o.grandTotal ?? o.total ?? 0, date: o.createdAt })),
  };

  const data = Object.fromEntries(await Promise.all(want.map(async (id) => [id, await build[id]()])));
  return { days, data };
}
