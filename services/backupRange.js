// Date-wise backups. Records that happen over time (sales, money, stock history ...) are taken by date;
// lists that describe how things are now (items, stock, customers, settings ...) are always taken whole,
// so every date-wise file can be restored on its own.
import { dhakaRange } from '../utils/dateRange.js';

export const DATED = new Set(['sales', 'historicalSales', 'payments', 'returns', 'orders', 'quotations', 'invoiceAccessTokens', 'stockMovements', 'damagedStock',
  'purchases', 'supplierBills', 'supplierPayments', 'productionJobs', 'expenses', 'financialTransactions', 'auditLogs', 'migrationImports']);
// an old record that changed in the period (a due collected, an invoice edited, an entry voided) belongs to it too
const STAMPS = ['createdAt', 'updatedAt', 'editedAt', 'verifiedAt', 'voidedAt', 'reversedAt'];

export function rangeFilter(name, range) {
  if (!range?.from || !range?.to || !DATED.has(name)) return {};
  const { start, end } = dhakaRange(range.from, range.to);
  return { $or: [...STAMPS.map((f) => ({ [f]: { $gte: start, $lt: end } })), { createdAt: { $exists: false } }] };
}

/** when a record last changed; used to decide whether a backup copy is newer than what is saved */
export const lastChange = (d) => Math.max(0, ...STAMPS.map((f) => (d[f] instanceof Date ? d[f].getTime() : 0)));
