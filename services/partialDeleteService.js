// Delete only the chosen parts of the data. Staff accounts, settings, permission presets and the audit log are never touched.
// needs = parts that would be left pointing at deleted records, so they have to be deleted together.
import { getCollections, getDb, COLLECTION_NAMES } from '../config/db.js';
import { STAFF_ROLES } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { confirmIdentity } from './backupService.js';
import { ensureDefaults } from './defaultsService.js';
import { logAudit } from './auditService.js';

export const DELETE_PHRASE = 'DELETE';
const PRODUCTION = COLLECTION_NAMES.filter((n) => /production/i.test(n));

export const DELETE_PARTS = [
  { id: 'sales', label: 'Invoices, sales, payments, returns, online orders and quotations', collections: ['sales', 'historicalSales', 'payments', 'returns', 'orders', 'quotations', 'invoiceAccessTokens'], ledger: 'payment',
    note: 'Customer dues and these money entries disappear. Stock that was sold does not come back.' },
  { id: 'stock', label: 'Stock (quantities, batches and stock history)', collections: ['warehouses', 'inventory', 'inventoryBatches', 'stockMovements', 'damagedStock'],
    note: 'Every item will show zero stock.' },
  { id: 'books', label: 'Books / products', collections: ['books'], needs: ['stock'],
    note: 'Old invoices keep the printed names, but cannot be returned or edited.' },
  { id: 'names', label: 'Writers, translators, editors, publishers and categories', collections: ['authors', 'translators', 'editors', 'publishers', 'categories'], needs: ['books'] },
  { id: 'customers', label: 'Customers and their website logins', collections: ['customers', 'supportRequests'],
    note: 'Saved invoices keep the customer name and due.' },
  { id: 'suppliers', label: 'Suppliers, vendor bills, payments and purchases', collections: ['suppliers', 'supplierBills', 'supplierPayments', 'purchases', ...PRODUCTION], ledger: 'supplierPayment' },
  { id: 'expenses', label: 'Expenses', collections: ['expenses'], ledger: 'expense' },
  { id: 'accounts', label: 'Payment accounts and the whole cash / bank ledger', collections: ['accounts', 'financialTransactions'], needs: ['sales', 'suppliers', 'expenses'],
    note: 'The five standard accounts are made again, starting from zero.' },
  { id: 'banners', label: 'Storefront banners', collections: ['banners'] },
  { id: 'migration', label: 'Records imported from the old software', collections: ['migrationImports'], needs: ['sales', 'suppliers'] },
  { id: 'counters', label: 'Start numbering again from 1 (invoice, payment, item code ...)', collections: ['invoiceCounters'],
    note: 'Only numbers whose records are all gone start again from 1. Nothing else is deleted; other numbers carry on.' },
];

// which records use each number counter (run-invoice, seq-sku, old yearly invoice-2026 ...)
export const COUNTER_OWNERS = {
  invoice: ['sales'], 'opening-due': ['sales'], payment: ['payments'], return: ['returns'], order: ['orders'], quotation: ['quotations'],
  batch: ['inventoryBatches'], expense: ['expenses'], 'supplier-payment': ['supplierPayments', 'purchases'], purchase: ['purchases'],
  'production-job': ['productionJobs'], sku: ['books'], customer: ['customers'],
};
export const counterName = (id) => String(id).replace(/^(run|seq)-/, '').replace(/-\d{4}$/, '');

/** A counter is removed only when nothing uses its numbers any more, so a number can never be given twice. */
async function resetCounters(c) {
  const ids = [];
  for (const { _id } of await c.invoiceCounters.find({}).toArray()) {
    const owners = COUNTER_OWNERS[counterName(_id)];
    if (!owners) continue;
    const used = await Promise.all(owners.map((n) => c[n].countDocuments()));
    if (used.every((n) => n === 0)) ids.push(_id);
  }
  return ids.length ? (await c.invoiceCounters.deleteMany({ _id: { $in: ids } })).deletedCount : 0;
}

/** The chosen parts plus everything they need, in the order of DELETE_PARTS. */
export function withNeeds(ids) {
  const want = new Set();
  const add = (id) => {
    const part = DELETE_PARTS.find((p) => p.id === id);
    if (!part) throw new AppError(400, `Unknown part: ${id}`);
    if (want.has(id)) return;
    want.add(id);
    (part.needs || []).forEach(add);
  };
  ids.forEach(add);
  return DELETE_PARTS.filter((p) => want.has(p.id));
}

const customerLogins = { role: { $nin: STAFF_ROLES } };

export async function deleteOptions() {
  const c = getCollections();
  return Promise.all(DELETE_PARTS.map(async ({ id, label, needs = [], note = '', collections }) => {
    const counts = await Promise.all(collections.map((n) => c[n].countDocuments()));
    return { id, label, needs, note, count: counts.reduce((t, n) => t + n, 0) };
  }));
}

export async function deleteParts({ parts, confirm, ...who }) {
  if (confirm !== DELETE_PHRASE) throw new AppError(400, `Type ${DELETE_PHRASE} to confirm`);
  if (!Array.isArray(parts) || !parts.length) throw new AppError(400, 'Choose what to delete');
  const chosen = withNeeds(parts);
  await confirmIdentity(who);
  const c = getCollections();
  const has = (id) => chosen.some((p) => p.id === id);
  // stock held for open orders / quotations: removing the stock under them would leave them stuck
  if (has('stock') && !has('sales') && (await c.inventory.findOne({ quantityReserved: { $gt: 0 } }))) {
    throw new AppError(409, 'Some stock is held for open online orders or quotations. Cancel them first, or also choose "Invoices, sales..."');
  }
  const deleted = {};
  for (const part of chosen) { // 'counters' is last in the list, so it sees what is left after the others
    if (part.id === 'counters') { deleted[part.id] = await resetCounters(c); continue; }
    let n = 0;
    for (const name of part.collections) n += (await c[name].deleteMany({})).deletedCount;
    if (part.ledger) await c.financialTransactions.deleteMany({ referenceType: part.ledger });
    deleted[part.id] = n;
  }
  if (has('sales') && !has('stock')) { // the orders and quotations that held stock are gone, so release it
    await c.inventory.updateMany({}, { $set: { quantityReserved: 0 } });
    await c.inventoryBatches.updateMany({}, { $set: { quantityReserved: 0 } });
  }
  if (has('customers')) await getDb().collection('users').deleteMany(customerLogins);
  await ensureDefaults();
  await logAudit({ actorId: who.user._id, action: 'data.partially_deleted', entityType: 'system', after: { deleted } });
  return deleted;
}
