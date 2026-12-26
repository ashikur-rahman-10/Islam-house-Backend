import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { getSettings } from './settingsService.js';
import { dhakaRange, monthStartDhaka, todayDhaka } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';
import { stockMap, stockOf, lowStock } from './inventoryService.js';
import { supplierBalances } from './purchaseService.js';
import { isCombo } from '../config/combo.js';

const DAY = { $dateToString: { format: '%Y-%m-%d', date: '$finalizedAt', timezone: 'Asia/Dhaka' } };
const r2 = (n) => round2(n || 0);
const empMatch = (e) => (Array.isArray(e) ? { $in: e } : e);

async function salesTotals(start, end, employeeId) {
  const { sales, returns } = getCollections();
  const match = { finalizedAt: { $gte: start, $lt: end }, ...(employeeId && { salesExecutiveId: empMatch(employeeId) }) };
  const [s] = await sales.aggregate([
    { $match: match },
    { $group: { _id: null, invoices: { $sum: 1 }, gross: { $sum: '$subtotal' }, discounts: { $sum: '$discountTotal' }, shipping: { $sum: '$shippingFee' }, billed: { $sum: '$grandTotal' }, cogs: { $sum: { $sum: '$items.costTotal' } } } },
  ]).toArray();
  const rp = [
    { $match: { createdAt: { $gte: start, $lt: end }, status: 'approved' } },
    ...(employeeId ? [{ $lookup: { from: 'sales', localField: 'invoiceId', foreignField: '_id', as: 's' } }, { $match: { 's.salesExecutiveId': empMatch(employeeId) } }] : []),
    { $group: { _id: null, value: { $sum: '$totalRefund' }, costRestored: { $sum: { $sum: '$items.costRestored' } } } },
  ];
  const [r] = await returns.aggregate(rp).toArray();
  const t = { invoices: s?.invoices || 0, gross: r2(s?.gross), discounts: r2(s?.discounts), shipping: r2(s?.shipping), billed: r2(s?.billed), soldCost: r2(s?.cogs), returns: r2(r?.value), costRestored: r2(r?.costRestored) };
  t.net = r2(t.gross - t.discounts - t.returns);
  t.cogs = r2(t.soldCost - t.costRestored);
  return t;
}

export const salesSummary = salesTotals;
const range = (q) => dhakaRange(q.from, q.to);

export async function salesReport(q, { employeeId } = {}) {
  const { sales } = getCollections();
  const { start, end } = range(q);
  const emp = employeeId || q.employeeId;
  const match = { finalizedAt: { $gte: start, $lt: end }, ...(emp && { salesExecutiveId: empMatch(emp) }), ...(q.channel && { saleChannel: q.channel }) };
  const grp = { invoices: { $sum: 1 }, gross: { $sum: '$subtotal' }, discounts: { $sum: '$discountTotal' }, billed: { $sum: '$grandTotal' }, paidSoFar: { $sum: '$paidAmount' }, dueNow: { $sum: '$dueAmount' } }; // paid / due TODAY on invoices issued in the period (not cash received in the period: see the Collections report)
  const SOURCE = { $ifNull: ['$source', { $cond: [{ $eq: ['$saleChannel', 'online'] }, 'website', 'shop'] }] };
  const [byDay, byChannel, byEmployee, totals, bySource] = await Promise.all([
    sales.aggregate([{ $match: match }, { $group: { _id: DAY, ...grp } }, { $sort: { _id: 1 } }]).toArray(),
    sales.aggregate([{ $match: match }, { $group: { _id: '$saleChannel', ...grp } }]).toArray(),
    sales.aggregate([{ $match: match }, { $group: { _id: '$salesExecutiveId', ...grp } }, { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } }, { $addFields: { employee: { $first: '$u.name' } } }, { $project: { u: 0 } }, { $sort: { billed: -1 } }]).toArray(),
    salesTotals(start, end, emp),
    sales.aggregate([{ $match: match }, { $group: { _id: SOURCE, ...grp } }, { $sort: { billed: -1 } }]).toArray(),
  ]);
  const fix = (rows, key) => rows.map(({ _id, ...r }) => ({ [key]: _id, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? r2(v) : v])) }));
  return {
    summary: { invoices: totals.invoices, grossSales: totals.gross, discounts: totals.discounts, salesReturns: totals.returns, netSales: totals.net, shippingCharged: totals.shipping, invoiced: totals.billed },
    tables: { byDay: fix(byDay, 'date'), byChannel: fix(byChannel, 'channel'), byEmployee: fix(byEmployee, 'employeeId'), bySource: fix(bySource, 'source') },
    notes: ['Net sales = gross sales - discounts - sales returns (returns counted on the date of the return). Shipping is shown separately and is not part of net sales.', '"Paid so far" and "Due now" are today\'s balances of the invoices issued in this period. Cash actually received in the period is in the Collections report.'],
  };
}

export async function collectionsReport(q) {
  const { payments } = getCollections();
  const { start, end } = range(q);
  const base = { receivedAt: { $gte: start, $lt: end }, verificationStatus: 'verified' };
  const [coll, byMethod, byDay, out, pending] = await Promise.all([
    payments.aggregate([
      { $match: { ...base, paymentType: 'collection' } },
      { $lookup: { from: 'sales', localField: 'invoiceId', foreignField: '_id', as: 's' } },
      { $group: { _id: null, total: { $sum: '$amount' }, dueCollected: { $sum: { $cond: [{ $and: [{ $gt: [{ $size: '$s' }, 0] }, { $lt: [{ $first: '$s.finalizedAt' }, start] }] }, '$amount', 0] } } } },
    ]).toArray(),
    payments.aggregate([{ $match: { ...base, paymentType: 'collection' } }, { $group: { _id: '$method', amount: { $sum: '$amount' }, count: { $sum: 1 } } }, { $sort: { amount: -1 } }]).toArray(),
    payments.aggregate([{ $match: { ...base, paymentType: 'collection' } }, { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$receivedAt', timezone: 'Asia/Dhaka' } }, amount: { $sum: '$amount' } } }, { $sort: { _id: 1 } }]).toArray(),
    payments.aggregate([{ $match: { ...base, paymentType: { $in: ['refund', 'reversal'] } } }, { $group: { _id: '$paymentType', amount: { $sum: '$amount' } } }]).toArray(),
    payments.aggregate([{ $match: { verificationStatus: 'pending', paymentType: 'collection' } }, { $group: { _id: null, amount: { $sum: '$amount' }, count: { $sum: 1 } } }]).toArray(),
  ]);
  const o = Object.fromEntries(out.map((x) => [x._id, x.amount]));
  const collections = r2(coll[0]?.total);
  return {
    summary: {
      collections, dueCollected: r2(coll[0]?.dueCollected), refunds: r2(o.refund), reversals: r2(o.reversal),
      netCollections: r2(collections - (o.refund || 0) - (o.reversal || 0)), pendingVerificationAmount: r2(pending[0]?.amount), pendingVerificationCount: pending[0]?.count || 0,
    },
    tables: { byMethod: byMethod.map((x) => ({ method: x._id, count: x.count, amount: r2(x.amount) })), byDay: byDay.map((x) => ({ date: x._id, amount: r2(x.amount) })) },
    notes: ['Only verified payments count. "Due collected" = payments received in the period for invoices issued before the period.'],
  };
}

export async function duesReport() {
  const { sales } = getCollections();
  const rows = await sales.aggregate([
    { $match: { dueAmount: { $gt: 0 } } },
    { $group: { _id: '$customerId', name: { $first: '$customerSnapshot.name' }, phone: { $first: '$customerSnapshot.phone' }, invoices: { $sum: 1 }, due: { $sum: '$dueAmount' }, oldest: { $min: { $ifNull: ['$finalizedAt', '$openingDate'] } } } },
    { $sort: { due: -1 } },
  ]).toArray();
  const suppliers = await supplierBalances();
  const owedToSuppliers = r2(suppliers.reduce((s, x) => s + x.owed, 0));
  const supplierAdvance = r2(suppliers.reduce((s, x) => s + x.advance, 0));
  return {
    summary: { customerDue: r2(rows.reduce((s, x) => s + x.due, 0)), customersWithDue: rows.length, supplierOutstanding: owedToSuppliers, supplierAdvance },
    tables: {
      customers: rows.map((x) => ({ customerId: x._id, name: x.name, phone: x.phone, invoices: x.invoices, due: r2(x.due), oldestInvoice: x.oldest, ageDays: Math.floor((Date.now() - x.oldest) / 86400000) })),
      suppliers: suppliers.filter((x) => x.outstanding !== 0).map((x) => ({ supplier: x.name, purchased: x.purchased, paid: x.paid, outstanding: x.outstanding })),
    },
    notes: ['"Owed to suppliers" counts only suppliers/vendors we still have to pay. Money we paid in advance (or a vendor owes us) is shown separately as "supplier advance", so it is never hidden.'],
  };
}

export async function stockReport() {
  const { books, inventoryBatches, damagedStock } = getCollections();
  // a combo holds no stock of its own (its items are already counted), so it is left out
  const every = (await books.find({}, { projection: { title: 1, sku: 1, sellingPrice: 1, reorderLevel: 1, status: 1, isPackage: 1, components: 1 } }).sort({ title: 1 }).toArray()).filter((b) => !isCombo(b));
  const [map, val, dmg] = await Promise.all([
    stockMap(every.map((b) => b._id)),
    inventoryBatches.aggregate([{ $group: { _id: '$bookId', value: { $sum: { $multiply: ['$quantityRemaining', '$landedUnitCost'] } }, batches: { $sum: { $cond: [{ $gt: ['$quantityRemaining', 0] }, 1, 0] } } } }]).toArray(),
    damagedStock.aggregate([{ $match: { status: 'quarantine' } }, { $group: { _id: '$bookId', qty: { $sum: '$quantity' } } }]).toArray(),
  ]);
  const V = new Map(val.map((x) => [String(x._id), x])); const D = new Map(dmg.map((x) => [String(x._id), x.qty]));
  // an archived item is listed only while copies of it are still on the shelf
  const all = every.filter((b) => b.status !== 'archived' || stockOf(map, b._id).onHand > 0);
  const rows = all.map((b) => {
    const s = stockOf(map, b._id); const v = V.get(String(b._id));
    return { sku: b.sku, title: b.title, onHand: s.onHand, reserved: s.reserved, available: s.available, activeBatches: v?.batches || 0, avgUnitCost: s.onHand ? r2((v?.value || 0) / s.onHand) : 0, stockValue: r2(v?.value), retailValue: r2(s.onHand * b.sellingPrice), damagedHeld: D.get(String(b._id)) || 0, reorderLevel: b.reorderLevel, low: b.status !== 'archived' && s.available <= b.reorderLevel };
  });
  return {
    summary: { titles: rows.length, unitsOnHand: rows.reduce((s, r) => s + r.onHand, 0), stockValueAtCost: r2(rows.reduce((s, r) => s + r.stockValue, 0)), retailValue: r2(rows.reduce((s, r) => s + r.retailValue, 0)), lowStockTitles: rows.filter((r) => r.low).length, damagedUnitsHeld: rows.reduce((s, r) => s + r.damagedHeld, 0) },
    tables: { stock: rows }, notes: ['Stock value is the sum of each remaining batch quantity x its own landed unit cost (FIFO). Damaged returns are held separately and are not in on-hand stock.'],
  };
}

/** Units sold and units damaged in the period, and units in stock right now: for the dashboard pie chart. */
export async function stockMix(q) {
  const { sales, stockMovements, damagedStock, inventory } = getCollections();
  const { start, end } = range(q);
  const [sold, dmgMoves, dmgReturns, onHand] = await Promise.all([
    sales.aggregate([{ $match: { finalizedAt: { $gte: start, $lt: end } } }, { $unwind: '$items' }, { $group: { _id: null, qty: { $sum: '$items.quantity' } } }]).toArray(),
    stockMovements.aggregate([{ $match: { type: 'damage', createdAt: { $gte: start, $lt: end } } }, { $group: { _id: null, qty: { $sum: { $abs: '$quantityChange' } } } }]).toArray(),
    damagedStock.aggregate([{ $match: { createdAt: { $gte: start, $lt: end } } }, { $group: { _id: null, qty: { $sum: '$quantity' } } }]).toArray(),
    inventory.aggregate([{ $group: { _id: null, qty: { $sum: '$quantityOnHand' } } }]).toArray(),
  ]);
  const unitsSold = sold[0]?.qty || 0;
  const unitsDamaged = (dmgMoves[0]?.qty || 0) + (dmgReturns[0]?.qty || 0);
  const unitsInStock = onHand[0]?.qty || 0;
  return {
    summary: { unitsSold, unitsDamaged, unitsInStock },
    tables: { slices: [{ name: 'Sold', units: unitsSold }, { name: 'Damaged', units: unitsDamaged }, { name: 'In stock now', units: unitsInStock }] },
    notes: ['Sold and damaged are counted inside the chosen dates (sold = units on invoices, before returns). "In stock now" is today\'s stock on hand, whatever the dates.'],
  };
}

export async function expensesReport(q) {
  const { expenses } = getCollections();
  const { start, end } = range(q);
  const base = { expenseDate: { $gte: start, $lt: end }, status: 'posted' };
  const match = { ...base, kind: { $ne: 'owner_withdrawal' } }; // business expenses only
  const [byCat, list, withdrawals] = await Promise.all([
    expenses.aggregate([{ $match: match }, { $group: { _id: '$category', amount: { $sum: '$amount' }, count: { $sum: 1 } } }, { $sort: { amount: -1 } }]).toArray(),
    expenses.find(match).sort({ expenseDate: -1 }).toArray(),
    expenses.find({ ...base, kind: 'owner_withdrawal' }).sort({ expenseDate: -1 }).toArray(),
  ]);
  return {
    summary: { total: r2(byCat.reduce((s, x) => s + x.amount, 0)), entries: list.length, ownerWithdrawals: r2(withdrawals.reduce((s, x) => s + x.amount, 0)) },
    tables: {
      byCategory: byCat.map((x) => ({ category: x._id, count: x.count, amount: r2(x.amount) })),
      entries: list.map((e) => ({ number: e.expenseNumber, date: e.expenseDate, category: e.category, description: e.description, method: e.paymentMethod, amount: e.amount })),
      ownerWithdrawalList: withdrawals.map((e) => ({ number: e.expenseNumber, date: e.expenseDate, method: e.paymentMethod, reference: e.reference, amount: e.amount })),
    },
    notes: ['Voided expenses are excluded. Owner withdrawals are listed separately: they are not a business expense and do not reduce operating profit.'],
  };
}

export async function profitLoss(q) {
  const { expenses } = getCollections();
  const { start, end } = range(q);
  const t = await salesTotals(start, end);
  const when = { expenseDate: { $gte: start, $lt: end }, status: 'posted' };
  const [byCat, wd] = await Promise.all([
    expenses.aggregate([{ $match: { ...when, kind: { $ne: 'owner_withdrawal' } } }, { $group: { _id: '$category', amount: { $sum: '$amount' } } }, { $sort: { amount: -1 } }]).toArray(),
    expenses.aggregate([{ $match: { ...when, kind: 'owner_withdrawal' } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]).toArray(),
  ]);
  const opex = r2(byCat.reduce((s, x) => s + x.amount, 0));
  const ownerWithdrawals = r2(wd[0]?.amount);
  const grossProfit = r2(t.net - t.cogs);
  const deliveryIncome = t.shipping;
  const operatingProfit = r2(grossProfit + deliveryIncome - opex);
  return {
    summary: { grossSales: t.gross, discounts: t.discounts, salesReturns: t.returns, netSales: t.net, cogs: t.cogs, grossProfit, deliveryIncome, operatingExpenses: opex, operatingProfit, ownerWithdrawals, profitAfterWithdrawals: r2(operatingProfit - ownerWithdrawals) },
    tables: { expensesByCategory: byCat.map((x) => ({ category: x._id, amount: r2(x.amount) })) },
    notes: [
      'INCLUDED: sales at invoice price less discounts and returns; COGS = actual FIFO batch cost of the copies sold (cost of sellable returns is removed); all posted operating expenses.',
      `DELIVERY: delivery charges collected from customers (${t.shipping}) are counted as income, because the courier cost is recorded as an expense. Operating profit = gross profit + delivery charges - expenses.`,
      'EXCLUDED: purchases and book-production costs (they become stock, then cost of books sold when sold), supplier and vendor payments, purchase discounts/returns.',
      'Owner withdrawals (money the owner took) are NOT an expense: operating profit ignores them; "profit after withdrawals" shows what is left.',
      'Damaged/unsellable returns keep their cost in COGS (treated as a loss).',
      'This is a basic management P&L, not statutory accounting. It is only as accurate as the purchase costs and opening stock entered.',
    ],
  };
}

export async function dashboard() {
  const today = todayDhaka(); const month = monthStartDhaka();
  const [d, m, cToday, due, low, exToday] = await Promise.all([
    salesTotals(...Object.values(dhakaRange(today, today))),
    salesTotals(...Object.values(dhakaRange(month, today))),
    collectionsReport({ from: today, to: today }),
    duesReport(),
    lowStock(),
    expensesReport({ from: today, to: today }),
  ]);
  const monthPL = await profitLoss({ from: month, to: today });
  return {
    today: { netSales: d.net, invoices: d.invoices, collections: cToday.summary.netCollections, expenses: exToday.summary.total },
    month: { netSales: m.net, invoices: m.invoices, operatingProfit: monthPL.summary.operatingProfit },
    customerDue: due.summary.customerDue, supplierOutstanding: due.summary.supplierOutstanding, lowStockCount: low.length,
  };
}

/**
 * The plain "income and expense" statement for any period (a month, a year, any dates), written for people who are not accountants.
 * Two views of the same period: PROFIT (did the business earn more than it cost?) and CASH (how much money came in and went out?).
 * They differ on purpose: paying a printer or buying paper is cash out, but it is not a loss - it becomes the cost of books when they are sold.
 */
export async function statement(q) {
  const { sales, supplierPayments, productionJobs, historicalSales } = getCollections();
  const { start, end } = range(q);
  const SOURCE = { $ifNull: ['$source', { $cond: [{ $eq: ['$saleChannel', 'online'] }, 'website', 'shop'] }] };
  const [pl, coll, ex, dues, stock, bySource, vendorPaid, built, hist] = await Promise.all([
    profitLoss(q), collectionsReport(q), expensesReport(q), duesReport(), stockReport(),
    sales.aggregate([{ $match: { finalizedAt: { $gte: start, $lt: end } } }, { $group: { _id: SOURCE, invoices: { $sum: 1 }, billed: { $sum: '$grandTotal' } } }, { $sort: { billed: -1 } }]).toArray(),
    supplierPayments.aggregate([{ $match: { paidAt: { $gte: start, $lt: end } } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]).toArray(),
    productionJobs.aggregate([{ $match: { status: { $ne: 'cancelled' } } }, { $unwind: '$lines' }, { $match: { 'lines.createdAt': { $gte: start, $lt: end } } }, { $group: { _id: '$lines.category', amount: { $sum: '$lines.amount' } } }, { $sort: { amount: -1 } }]).toArray(),
    historicalSales.find({ month: { $gte: q.from.slice(0, 7), $lte: q.to.slice(0, 7) } }).sort({ month: 1 }).toArray(),
  ]);
  const s = pl.summary;
  const cashIn = coll.summary.netCollections;
  const cashOutExpenses = ex.summary.total;
  const cashOutVendors = r2(vendorPaid[0]?.amount);
  const cashOutWithdrawals = s.ownerWithdrawals;
  const productionSpent = r2(built.reduce((t, x) => t + x.amount, 0));
  return {
    summary: {
      // PROFIT view
      netSales: s.netSales, deliveryIncome: s.deliveryIncome, cogs: s.cogs, grossProfit: s.grossProfit,
      expenses: s.operatingExpenses, profit: s.operatingProfit, ownerWithdrawals: s.ownerWithdrawals, profitAfterWithdrawals: s.profitAfterWithdrawals,
      // CASH view
      cashIn, cashOutExpenses, cashOutVendors, cashOutWithdrawals,
      cashChange: r2(cashIn - cashOutExpenses - cashOutVendors - cashOutWithdrawals),
      // information
      productionSpent, previousSales: r2(hist.reduce((t, x) => t + x.amount, 0)),
      stockValue: stock.summary.stockValueAtCost, customerDue: dues.summary.customerDue, owedToSuppliers: dues.summary.supplierOutstanding, supplierAdvance: dues.summary.supplierAdvance,
    },
    tables: {
      expensesByCategory: ex.tables.byCategory, salesBySource: bySource.map((x) => ({ source: x._id, invoices: x.invoices, amount: r2(x.billed) })),
      productionByCategory: built.map((x) => ({ category: x._id, amount: r2(x.amount) })), previousMonths: hist.map((x) => ({ month: x.month, amount: x.amount })),
    },
    notes: [
      'PROFIT = what we sold (after discounts and returns) + delivery charges, minus the cost of the books sold, minus running expenses (rent, salary, bills, marketing, courier...).',
      'CASH = money that actually came in (collections) minus money that went out (expenses, payments to suppliers and workshops, owner withdrawals). Paying a printer is cash out but not a loss: it is the cost of the books and reaches profit only when they are sold.',
      'Book-production spending is shown for information. It is not deducted from profit when spent.',
      'Previous sales come from the old software and cover whole months only.',
    ],
  };
}

// ======================= Advanced analytics =======================
import { ageInDays, agingBucket, AGING_BUCKETS, buildTrendRows } from './reportMath.js';

const TZ = 'Asia/Dhaka';
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);

/** Day / month / year history: sales, COGS, profit, expenses, purchase cost and owner withdrawals */
export async function trendReport(q) {
  const { sales, returns, expenses, purchases } = getCollections();
  const { start, end } = range(q);
  const fmt = { year: '%Y', month: '%Y-%m' }[q.granularity] || '%Y-%m-%d';
  const key = (field) => ({ $dateToString: { format: fmt, date: field, timezone: TZ } });
  const spend = (kind) => expenses.aggregate([
    { $match: { expenseDate: { $gte: start, $lt: end }, status: 'posted', kind } },
    { $group: { _id: key('$expenseDate'), amount: { $sum: '$amount' } } },
  ]).toArray();
  const [s, r, e, w, p] = await Promise.all([
    sales.aggregate([{ $match: { finalizedAt: { $gte: start, $lt: end } } }, { $group: { _id: key('$finalizedAt'), invoices: { $sum: 1 }, gross: { $sum: '$subtotal' }, discounts: { $sum: '$discountTotal' }, shipping: { $sum: '$shippingFee' }, soldCost: { $sum: { $sum: '$items.costTotal' } } } }]).toArray(),
    returns.aggregate([{ $match: { createdAt: { $gte: start, $lt: end }, status: 'approved' } }, { $group: { _id: key('$createdAt'), value: { $sum: '$totalRefund' }, costRestored: { $sum: { $sum: '$items.costRestored' } } } }]).toArray(),
    spend({ $ne: 'owner_withdrawal' }),
    spend('owner_withdrawal'),
    purchases.aggregate([{ $match: { status: 'received', receivedAt: { $gte: start, $lt: end } } }, { $group: { _id: key('$receivedAt'), amount: { $sum: '$totalCost' } } }]).toArray(),
  ]);
  const rows = buildTrendRows({ sales: s, returns: r, expenses: e, withdrawals: w, purchases: p });
  const t = (k) => r2(rows.reduce((x, y) => x + y[k], 0));
  return {
    summary: {
      netSales: t('netSales'), cogs: t('cogs'), grossProfit: t('grossProfit'), grossMarginPct: pct(t('grossProfit'), t('netSales')),
      operatingExpenses: t('expenses'), netOperatingProfit: t('operatingProfit'),
      ownerWithdrawals: t('ownerWithdrawals'), profitAfterWithdrawals: t('profitAfterWithdrawals'), purchaseCost: t('purchaseCost'),
    },
    tables: { [{ year: 'yearly', month: 'monthly' }[q.granularity] || 'daily']: rows },
    notes: [
      'Net sales = gross sales - discounts - returns. COGS = actual FIFO batch cost of the copies sold. Operating profit = gross profit - business expenses.',
      'Purchase cost = value of purchases RECEIVED in the period. It is not subtracted from profit (stock bought becomes COGS when sold), so a big purchase month does not look like a loss.',
      'Owner withdrawals are money the owner took out. They are not a business expense; "profit after withdrawals" shows what is left of the profit.',
    ],
  };
}

/** Best sellers in the period + slow-moving stock (has stock, no recent sale) */
export async function booksPerformance(q) {
  const { sales, books, inventoryBatches } = getCollections();
  const { start, end } = range(q);
  const limit = Math.min(100, Number(q.limit) || 20);
  const slowDays = Math.max(1, Number(q.slowDays) || 90);
  const [best, last, stock] = await Promise.all([
    sales.aggregate([
      { $match: { finalizedAt: { $gte: start, $lt: end } } }, { $unwind: '$items' },
      { $group: { _id: '$items.bookId', units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' }, cost: { $sum: '$items.costTotal' } } },
      { $sort: { units: -1 } }, { $limit: limit },
    ]).toArray(),
    sales.aggregate([{ $unwind: '$items' }, { $group: { _id: '$items.bookId', last: { $max: '$finalizedAt' } } }]).toArray(),
    inventoryBatches.aggregate([{ $match: { quantityRemaining: { $gt: 0 } } }, { $group: { _id: '$bookId', onHand: { $sum: '$quantityRemaining' }, value: { $sum: { $multiply: ['$quantityRemaining', '$landedUnitCost'] } } } }]).toArray(),
  ]);
  const ids = [...new Set([...best.map((b) => String(b._id)), ...stock.map((s) => String(s._id))])];
  const docs = await books.find({ _id: { $in: [...new Set([...best.map((b) => b._id), ...stock.map((s) => s._id)])] } }, { projection: { title: 1, sku: 1 } }).toArray();
  void ids;
  const info = new Map(docs.map((d) => [String(d._id), d]));
  const lastBy = new Map(last.map((l) => [String(l._id), l.last]));
  const cutoff = Date.now() - slowDays * 86400000;
  const slow = stock
    .filter((s) => { const l = lastBy.get(String(s._id)); return !l || new Date(l).getTime() < cutoff; })
    .map((s) => { const l = lastBy.get(String(s._id)); return { sku: info.get(String(s._id))?.sku, title: info.get(String(s._id))?.title, onHand: s.onHand, stockValue: r2(s.value), lastSold: l || null, daysSinceLastSale: l ? ageInDays(l) : null }; })
    .sort((a, b) => b.stockValue - a.stockValue).slice(0, 100);
  return {
    summary: { bestSellerTitles: best.length, slowMovingTitles: slow.length, slowMovingStockValue: r2(slow.reduce((x, y) => x + y.stockValue, 0)), slowMovingRule: `in stock, no sale in ${slowDays} days` },
    tables: {
      bestSelling: best.map((b) => ({ sku: info.get(String(b._id))?.sku, title: info.get(String(b._id))?.title, unitsSold: b.units, revenue: r2(b.revenue), cost: r2(b.cost), profit: r2(b.revenue - b.cost) })),
      slowMoving: slow,
    },
    notes: ['Best sellers are ranked by units sold before returns. Slow-moving value is at FIFO batch cost.'],
  };
}

const DIMENSIONS = {
  author: { col: 'authors', from: 'books', unwind: '$book.authorIds' },
  publisher: { col: 'publishers', from: 'books', key: '$book.publisherId' },
  category: { col: 'categories', from: 'books', unwind: '$book.categoryIds' },
  employee: { col: 'users', key: '$salesExecutiveId' },
};

/** Sales, cost and profit grouped by author / publisher / category / employee */
export async function dimensionReport(q) {
  const { sales } = getCollections();
  const dim = DIMENSIONS[q.dimension];
  if (!dim) throw new AppError(400, 'dimension must be author, publisher, category or employee');
  const { start, end } = range(q);
  const pipeline = [{ $match: { finalizedAt: { $gte: start, $lt: end } } }, { $unwind: '$items' }];
  if (dim.from) pipeline.push({ $lookup: { from: 'books', localField: 'items.bookId', foreignField: '_id', as: 'book', pipeline: [{ $project: { authorIds: 1, publisherId: 1, categoryIds: 1 } }] } }, { $addFields: { book: { $first: '$book' } } });
  if (dim.unwind) pipeline.push({ $unwind: { path: dim.unwind, preserveNullAndEmptyArrays: true } });
  const keyExpr = dim.unwind || dim.key;
  pipeline.push(
    { $group: { _id: keyExpr, units: { $sum: '$items.quantity' }, revenue: { $sum: '$items.lineTotal' }, cost: { $sum: '$items.costTotal' }, invoices: { $addToSet: '$_id' } } },
    { $lookup: { from: dim.col, localField: '_id', foreignField: '_id', as: 'ref', pipeline: [{ $project: { name: 1 } }] } },
    { $project: { name: { $ifNull: [{ $first: '$ref.name' }, 'Unassigned'] }, units: 1, revenue: 1, cost: 1, invoices: { $size: '$invoices' } } },
    { $sort: { revenue: -1 } },
  );
  const rows = (await sales.aggregate(pipeline).toArray()).map((x) => ({ name: x.name, invoices: x.invoices, unitsSold: x.units, revenue: r2(x.revenue), cost: r2(x.cost), profit: r2(x.revenue - x.cost), marginPct: pct(x.revenue - x.cost, x.revenue) }));
  return {
    summary: { groups: rows.length, revenue: r2(rows.reduce((a, b) => a + b.revenue, 0)), profit: r2(rows.reduce((a, b) => a + b.profit, 0)) },
    tables: { [q.dimension]: rows },
    notes: ['Revenue is the item value after discounts (shipping excluded, before returns). An item with several creators/categories is counted under each of them, so group totals can exceed overall sales.'],
  };
}

/** Customer due aging: 0-30 / 31-60 / 61-90 / 90+ days since the invoice date */
export async function agingReport() {
  const rows = await getCollections().sales.find({ dueAmount: { $gt: 0 } }, { projection: { invoiceNumber: 1, finalizedAt: 1, openingDate: 1, dueAmount: 1, customerId: 1, customerSnapshot: 1 } }).toArray();
  const byCust = new Map(); const totals = Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0]));
  const invoices = rows.map((r) => {
    const days = ageInDays(r.finalizedAt || r.openingDate); const bucket = agingBucket(days);
    const k = String(r.customerId);
    const c = byCust.get(k) || { customer: r.customerSnapshot?.name || 'Unknown', phone: r.customerSnapshot?.phone || '', ...Object.fromEntries(AGING_BUCKETS.map((b) => [b, 0])), total: 0, oldestDays: 0 };
    c[bucket] = r2(c[bucket] + r.dueAmount); c.total = r2(c.total + r.dueAmount); c.oldestDays = Math.max(c.oldestDays, days);
    byCust.set(k, c); totals[bucket] = r2(totals[bucket] + r.dueAmount);
    return { invoiceNumber: r.invoiceNumber, customer: r.customerSnapshot?.name || '', date: r.finalizedAt || r.openingDate, ageDays: days, bucket, due: r2(r.dueAmount) };
  }).sort((a, b) => b.ageDays - a.ageDays);
  return {
    summary: { totalDue: r2(Object.values(totals).reduce((a, b) => a + b, 0)), ...Object.fromEntries(AGING_BUCKETS.map((b) => [`due_${b}`, totals[b]])) },
    tables: { byCustomer: [...byCust.values()].sort((a, b) => b.total - a.total), invoices },
    notes: ['Age counts days since the invoice date.'],
  };
}

/** Per account (cash, bank, bKash, Nagad, Rocket): opening -> movements -> closing, cross-checked with payment records */
export async function reconciliationReport(q) {
  const { accounts, financialTransactions, payments } = getCollections();
  const { start, end } = range(q);
  const sign = { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', { $multiply: ['$amount', -1] }] };
  const [accs, before, during, pay] = await Promise.all([
    accounts.find({}).sort({ createdAt: 1 }).toArray(),
    financialTransactions.aggregate([{ $match: { transactionDate: { $lt: start } } }, { $group: { _id: '$accountId', net: { $sum: sign } } }]).toArray(),
    financialTransactions.aggregate([{ $match: { transactionDate: { $gte: start, $lt: end } } }, { $group: { _id: { a: '$accountId', t: '$transactionType' }, net: { $sum: sign } } }]).toArray(),
    payments.aggregate([{ $match: { verificationStatus: 'verified', receivedAt: { $gte: start, $lt: end } } }, { $group: { _id: { a: '$accountId', t: '$paymentType' }, amount: { $sum: '$amount' } } }]).toArray(),
  ]);
  const B = new Map(before.map((x) => [String(x._id), x.net]));
  const D = new Map(); for (const x of during) { const m = D.get(String(x._id.a)) || {}; m[x._id.t] = x.net; D.set(String(x._id.a), m); }
  const P = new Map(); for (const x of pay) { const m = P.get(String(x._id.a)) || {}; m[x._id.t] = x.amount; P.set(String(x._id.a), m); }
  const rows = accs.map((a) => {
    const d = D.get(String(a._id)) || {}; const p = P.get(String(a._id)) || {};
    const opening = r2((a.openingBalance || 0) + (B.get(String(a._id)) || 0));
    const collections = r2((d.sale_collection || 0) + (d.order_payment || 0));
    const refundsReversals = r2((d.sale_refund || 0) + (d.payment_reversal || 0));
    const expensesNet = r2((d.expense || 0) + (d.expense_void || 0));
    const supplier = r2(d.supplier_payment || 0);
    const ownerW = r2((d.owner_withdrawal || 0) + (d.owner_withdrawal_void || 0));
    const other = r2(Object.entries(d).filter(([t]) => !['sale_collection', 'order_payment', 'sale_refund', 'payment_reversal', 'expense', 'expense_void', 'supplier_payment', 'owner_withdrawal', 'owner_withdrawal_void'].includes(t)).reduce((s, [, v]) => s + v, 0));
    const closing = r2(opening + collections + refundsReversals + expensesNet + supplier + ownerW + other);
    const paymentsNet = r2((p.collection || 0) - (p.reversal || 0) - (p.refund || 0));
    const ledgerPaymentsNet = r2(collections + refundsReversals);
    return { account: a.name, type: a.provider || a.type, opening, collections, refundsAndReversals: refundsReversals, expenses: expensesNet, supplierPayments: supplier, ownerWithdrawals: ownerW, other, systemClosing: closing, paymentRecordsNet: paymentsNet, difference: r2(paymentsNet - ledgerPaymentsNet) };
  });
  return {
    summary: { accounts: rows.length, totalSystemClosing: r2(rows.reduce((s, r) => s + r.systemClosing, 0)), accountsWithDifference: rows.filter((r) => r.difference !== 0).length },
    tables: { reconciliation: rows },
    notes: ['"Difference" compares verified payment records with the money ledger; it should be 0. Compare "System closing" with your real cash count or bank/MFS statement to find missing entries.'],
  };
}

/** Stock that has expired or will expire soon (only meaningful when expiry tracking is on) */
export async function expiryReport(q) {
  const { inventoryBatches, books } = getCollections();
  const warn = (await getSettings()).catalog?.expiryWarnDays || 90;
  const days = Math.min(730, Math.max(1, Number(q.days) || warn));
  const now = new Date(); const limit = new Date(now.getTime() + days * 86400000);
  const rows = await inventoryBatches.find({ quantityRemaining: { $gt: 0 }, expiryDate: { $ne: null, $lte: limit } }).sort({ expiryDate: 1 }).toArray();
  const info = new Map((await books.find({ _id: { $in: rows.map((r) => r.bookId) } }, { projection: { title: 1, sku: 1 } }).toArray()).map((b) => [String(b._id), b]));
  const table = rows.map((r) => {
    const left = Math.ceil((new Date(r.expiryDate) - now) / 86400000);
    return { sku: info.get(String(r.bookId))?.sku, item: info.get(String(r.bookId))?.title, batch: r.batchNumber, expiryDate: r.expiryDate, daysLeft: left, status: left < 0 ? 'EXPIRED' : 'expiring soon', quantity: r.quantityRemaining, valueAtCost: r2(r.quantityRemaining * r.landedUnitCost) };
  });
  const expired = table.filter((t) => t.daysLeft < 0);
  return {
    summary: { expiredUnits: expired.reduce((s, t) => s + t.quantity, 0), expiredValueAtCost: r2(expired.reduce((s, t) => s + t.valueAtCost, 0)), expiringSoonUnits: table.filter((t) => t.daysLeft >= 0).reduce((s, t) => s + t.quantity, 0), withinDays: days },
    tables: { batches: table },
    notes: ['Expired batches are never sold. They still count in "on hand" until you remove them: Inventory -> Adjust -> type "Damaged", choose the batch (this keeps a record and writes the loss off).', 'Only works when expiry tracking is switched on in Settings -> Catalog type.'],
  };
}
