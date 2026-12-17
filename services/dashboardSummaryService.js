import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import * as rep from './reportService.js';
import { lowStock } from './inventoryService.js';
import { dhakaRange, monthStartDhaka, todayDhaka } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';

const r2 = (n) => round2(n || 0);
// a card is computed only when this person may see its numbers, so restricted figures are never even queried
const may = (user, perms) => perms.some((p) => hasPermission(user, p));
const STOCK = [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL];
const STOCK_LOOK = [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW];
const SALES = [P.REPORTS_SALES, P.REPORTS_FINANCIAL];
const MONEY = [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW];

const row = (label, value, kind = 'money', tone) => ({ label, value, kind, ...(tone && { tone }) });
const sign = (v) => (v > 0 ? 'good' : v < 0 ? 'bad' : undefined);

/** Cash and bank balance of every account at the END of a day (opening balance + all money in - out up to then). */
async function balancesAt(end) {
  const { accounts, financialTransactions } = getCollections();
  const sums = await financialTransactions.aggregate([
    { $match: { transactionDate: { $lt: end } } },
    { $group: { _id: '$accountId', in: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } }, out: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } } } },
  ]).toArray();
  const m = new Map(sums.map((s) => [String(s._id), s]));
  const list = await accounts.find({}).sort({ createdAt: 1 }).toArray();
  return list.map((a) => { const s = m.get(String(a._id)) || { in: 0, out: 0 }; return { name: a.name, type: a.type, balance: r2((a.openingBalance || 0) + s.in - s.out) }; });
}

/**
 * The dashboard: six "overall" cards and eight cards for one chosen day (default today).
 * Every card carries its own small summary, which the page shows when the card is clicked.
 */
export async function dashboardSummary(user, { date } = {}) {
  const { sales, returns } = getCollections();
  const today = todayDhaka();
  const day = date || today;
  const { start, end } = dhakaRange(day, day);
  const month = monthStartDhaka();

  const can = {
    stockValue: may(user, STOCK), customerDue: may(user, MONEY), profitMonth: may(user, [P.PROFIT_VIEW]), vendorDue: may(user, MONEY),
    stockCount: may(user, STOCK_LOOK), lowStock: may(user, STOCK_LOOK),
    sold: may(user, SALES), transactions: may(user, MONEY), expenses: may(user, [P.REPORTS_FINANCIAL, P.EXPENSES_VIEW]),
    profit: may(user, [P.PROFIT_VIEW]), net: may(user, SALES), ret: may(user, SALES), profitLoss: may(user, [P.PROFIT_VIEW]),
    cash: may(user, [P.REPORTS_CASHBANK, P.REPORTS_FINANCIAL]),
  };
  const needStock = can.stockValue || can.stockCount;
  const needDues = can.customerDue || can.vendorDue;
  const needDayPL = can.profit || can.profitLoss || can.net || can.ret;

  const [stock, dues, monthPL, low, dayPL, collections, expenses, soldRows, retRows, accounts] = await Promise.all([
    needStock ? rep.stockReport() : null,
    needDues ? rep.duesReport() : null,
    can.profitMonth ? rep.profitLoss({ from: month, to: today }) : null,
    can.lowStock ? lowStock() : null,
    needDayPL ? rep.profitLoss({ from: day, to: day }) : null,
    can.transactions ? rep.collectionsReport({ from: day, to: day }) : null,
    can.expenses ? rep.expensesReport({ from: day, to: day }) : null,
    can.sold ? sales.aggregate([
      { $match: { finalizedAt: { $gte: start, $lt: end } } }, { $unwind: '$items' },
      { $group: { _id: '$items.bookId', title: { $first: '$items.titleSnapshot' }, qty: { $sum: '$items.quantity' }, amount: { $sum: '$items.lineTotal' } } },
      { $sort: { qty: -1 } },
    ]).toArray() : null,
    can.ret ? returns.find({ createdAt: { $gte: start, $lt: end }, status: 'approved' }).sort({ createdAt: -1 }).toArray() : null,
    can.cash ? balancesAt(end) : null,
  ]);
  const invoicesToday = (can.sold || can.net) ? await sales.countDocuments({ finalizedAt: { $gte: start, $lt: end } }) : 0;

  const overall = [];
  const daily = [];

  if (can.stockValue) {
    const s = stock.summary;
    overall.push({ id: 'stockValue', label: 'Stock product value', value: s.stockValueAtCost, kind: 'money', hint: `${s.unitsOnHand} copies`, summary: {
      rows: [row('Stock value (at cost)', s.stockValueAtCost), row('Stock value (at selling price)', s.retailValue), row('Copies in stock', s.unitsOnHand, 'count'), row('Book titles', s.titles, 'count')],
      table: { title: 'Biggest stock value', columns: [['title', 'Book'], ['onHand', 'In stock', 'count'], ['stockValue', 'Value', 'money']], rows: [...stock.tables.stock].sort((a, b) => b.stockValue - a.stockValue).slice(0, 8) },
      link: '/admin/stock' } });
  }
  if (can.customerDue) {
    const s = dues.summary;
    overall.push({ id: 'customerDue', label: 'Customer due', value: s.customerDue, kind: 'money', tone: s.customerDue > 0 ? 'bad' : undefined, hint: `${s.customersWithDue} customers`, summary: {
      rows: [row('Total customer due', s.customerDue, 'money', s.customerDue > 0 ? 'bad' : undefined), row('Customers with due', s.customersWithDue, 'count')],
      table: { title: 'Highest due', columns: [['name', 'Customer'], ['phone', 'Mobile'], ['invoices', 'Invoices', 'count'], ['due', 'Due', 'money']], rows: dues.tables.customers.slice(0, 8) },
      link: '/admin/dues' } });
  }
  if (can.profitMonth) {
    const s = monthPL.summary;
    overall.push({ id: 'profitMonth', label: 'Current month profit', value: s.operatingProfit, kind: 'money', tone: sign(s.operatingProfit), hint: `${month} to ${today}`, summary: {
      rows: [row('Net sales', s.netSales), row('Cost of books sold', s.cogs), row('Gross profit', s.grossProfit), row('Delivery income', s.deliveryIncome), row('Expenses', s.operatingExpenses), row('Profit / loss', s.operatingProfit, 'money', sign(s.operatingProfit))],
      table: { title: 'Expenses by category', columns: [['category', 'Category'], ['amount', 'Amount', 'money']], rows: monthPL.tables.expensesByCategory },
      note: 'Estimated, basic profit and loss for this month so far.', link: '/admin/statement' } });
  }
  if (can.vendorDue) {
    const s = dues.summary;
    overall.push({ id: 'vendorDue', label: 'Vendor due', value: s.supplierOutstanding, kind: 'money', tone: s.supplierOutstanding > 0 ? 'bad' : undefined, summary: {
      rows: [row('We still have to pay', s.supplierOutstanding, 'money', s.supplierOutstanding > 0 ? 'bad' : undefined), row('Paid in advance', s.supplierAdvance)],
      table: { title: 'By vendor', columns: [['supplier', 'Vendor'], ['purchased', 'Purchased', 'money'], ['paid', 'Paid', 'money'], ['outstanding', 'Balance', 'money']], rows: dues.tables.suppliers.slice(0, 8) },
      link: '/admin/purchases' } });
  }
  if (can.stockCount) {
    const rows = stock.tables.stock;
    overall.push({ id: 'stockCount', label: 'Stock item count', value: rows.length, kind: 'count', hint: `${stock.summary.unitsOnHand} copies`, summary: {
      rows: [row('Book titles', rows.length, 'count'), row('Copies in stock', stock.summary.unitsOnHand, 'count'), row('Titles in stock', rows.filter((r) => r.onHand > 0).length, 'count'), row('Titles out of stock', rows.filter((r) => r.onHand <= 0).length, 'count', rows.some((r) => r.onHand <= 0) ? 'bad' : undefined)],
      link: '/admin/stock' } });
  }
  if (can.lowStock) {
    overall.push({ id: 'lowStock', label: 'Low stock item', value: low.length, kind: 'count', tone: low.length ? 'bad' : undefined, summary: {
      rows: [row('Books at or below reorder level', low.length, 'count', low.length ? 'bad' : undefined)],
      table: { title: 'Running low', columns: [['title', 'Book'], ['available', 'Available', 'count'], ['reorderLevel', 'Reorder at', 'count']], rows: low.slice(0, 10).map((b) => ({ title: b.title, available: b.available, reorderLevel: b.reorderLevel ?? 0 })) },
      link: '/admin/stock' } });
  }

  if (can.sold) {
    const qty = soldRows.reduce((t, x) => t + x.qty, 0);
    daily.push({ id: 'sold', label: "Today's sold products", value: qty, kind: 'count', hint: `${invoicesToday} invoices`, summary: {
      rows: [row('Copies sold', qty, 'count'), row('Different books', soldRows.length, 'count'), row('Invoices', invoicesToday, 'count'), row('Sold amount', soldRows.reduce((t, x) => t + x.amount, 0))],
      table: { title: 'Books sold', columns: [['title', 'Book'], ['qty', 'Copies', 'count'], ['amount', 'Amount', 'money']], rows: soldRows.slice(0, 10).map((x) => ({ title: x.title, qty: x.qty, amount: r2(x.amount) })) },
      link: '/admin/invoices' } });
  }
  if (can.transactions) {
    const s = collections.summary;
    daily.push({ id: 'transactions', label: 'Daily transaction', value: s.netCollections, kind: 'money', hint: `${collections.tables.byMethod.reduce((t, x) => t + x.count, 0)} payments`, summary: {
      rows: [row('Money received', s.collections), row('Refunds', s.refunds), row('Reversals', s.reversals), row('Net received', s.netCollections), row('Waiting for verification', s.pendingVerificationAmount)],
      table: { title: 'By method', columns: [['method', 'Method'], ['count', 'Payments', 'count'], ['amount', 'Amount', 'money']], rows: collections.tables.byMethod },
      link: '/admin/payments' } });
  }
  if (can.expenses) {
    const s = expenses.summary;
    daily.push({ id: 'expenses', label: 'Expenses', value: s.total, kind: 'money', tone: s.total > 0 ? 'bad' : undefined, hint: `${s.entries} entries`, summary: {
      rows: [row('Business expenses', s.total), row('Entries', s.entries, 'count'), row('Owner withdrawals (not an expense)', s.ownerWithdrawals)],
      table: { title: 'By category', columns: [['category', 'Category'], ['count', 'Entries', 'count'], ['amount', 'Amount', 'money']], rows: expenses.tables.byCategory },
      link: '/admin/expenses' } });
  }
  if (can.profit) {
    const s = dayPL.summary;
    daily.push({ id: 'profit', label: 'Profit', value: s.grossProfit, kind: 'money', tone: sign(s.grossProfit), hint: 'Sales minus cost of books', summary: {
      rows: [row('Net sales', s.netSales), row('Cost of books sold', s.cogs), row('Profit (before expenses)', s.grossProfit, 'money', sign(s.grossProfit))],
      link: '/admin/statement' } });
  }
  if (can.net) {
    const s = dayPL.summary;
    daily.push({ id: 'net', label: 'Net sell', value: s.netSales, kind: 'money', hint: `${invoicesToday} invoices`, summary: {
      rows: [row('Gross sales', s.grossSales), row('Discounts', s.discounts), row('Returns', s.salesReturns), row('Net sales', s.netSales), row('Delivery charges', s.deliveryIncome)],
      link: '/admin/invoices' } });
  }
  if (can.ret) {
    daily.push({ id: 'returns', label: 'Selling return amount', value: dayPL.summary.salesReturns, kind: 'money', tone: dayPL.summary.salesReturns > 0 ? 'bad' : undefined, hint: `${retRows.length} returns`, summary: {
      rows: [row('Returned value', dayPL.summary.salesReturns, 'money', dayPL.summary.salesReturns > 0 ? 'bad' : undefined), row('Returns', retRows.length, 'count')],
      table: { title: 'Returns', columns: [['returnNumber', 'Return'], ['invoiceNumber', 'Invoice'], ['totalRefund', 'Value', 'money']], rows: retRows.slice(0, 10).map((x) => ({ returnNumber: x.returnNumber, invoiceNumber: x.invoiceNumber, totalRefund: x.totalRefund })) },
      link: '/admin/returns' } });
  }
  if (can.profitLoss) {
    const s = dayPL.summary;
    daily.push({ id: 'profitLoss', label: 'Profit / Loss', value: s.operatingProfit, kind: 'money', tone: sign(s.operatingProfit), hint: s.operatingProfit < 0 ? 'Loss' : s.operatingProfit > 0 ? 'Profit' : '', summary: {
      rows: [row('Profit (before expenses)', s.grossProfit), row('Delivery income', s.deliveryIncome), row('Expenses', s.operatingExpenses), row('Profit / loss', s.operatingProfit, 'money', sign(s.operatingProfit))],
      link: '/admin/statement' } });
  }
  if (can.cash) {
    const cash = accounts.filter((a) => a.type === 'cash').reduce((t, a) => t + a.balance, 0);
    daily.push({ id: 'closingCash', label: "Today's closing cash amount", value: r2(cash), kind: 'money', hint: day === today ? 'Right now' : 'End of that day', summary: {
      rows: [...accounts.map((a) => row(a.name, a.balance)), row('All accounts together', r2(accounts.reduce((t, a) => t + a.balance, 0)))],
      note: 'The big number is the cash accounts only. Bank and mobile money are listed here.', link: '/admin/accounts' } });
  }

  return { date: day, today, overall, daily };
}
