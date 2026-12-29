// Audit report: the audit entries turned into readable "what was it, what is it now" rows, one report per subject.
import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { dhakaRange } from '../utils/dateRange.js';
import { escapeRegex, paging } from '../utils/helpers.js';
import { toObjectId } from '../utils/objectId.js';

const STOCK = /^(stock|purchase|production)\./;
export const REPORT_GROUPS = {
  books: { label: 'Books', match: { entityType: 'book', action: { $not: STOCK } } },
  expenses: { label: 'Expenses', match: { entityType: { $in: ['expense', 'expense_category'] } } },
  sales: { label: 'Invoices & sales', match: { entityType: { $in: ['sale', 'invoice', 'quotation', 'order', 'return'] } } },
  payments: { label: 'Payments & accounts', match: { entityType: { $in: ['payment', 'supplier_payment', 'supplier_bill', 'account'] } } },
  customers: { label: 'Customers', match: { entityType: 'customer' } },
  suppliers: { label: 'Suppliers', match: { entityType: 'supplier' } },
  stock: { label: 'Stock', match: { action: STOCK } },
  names: { label: 'Writers & categories', match: { entityType: { $in: ['authors', 'translators', 'editors', 'publishers', 'categories'] } } },
  employees: { label: 'Employees & logins', match: { entityType: { $in: ['user', 'role_template'] } } },
  settings: { label: 'Settings & data', match: { entityType: { $in: ['settings', 'banner', 'system', 'migration', 'upload'] } } },
};

const LABELS = {
  title: 'Name', sellingPrice: 'MRP', salePrice: 'Sale price', purchaseCost: 'Purchase cost', isPublished: 'On website', grandTotal: 'Total', name: 'Name',
  description: 'Note', amount: 'Amount', category: 'Category', status: 'Status', phone: 'Mobile', address: 'Address', items: 'Items',
};
const human = (key) => LABELS[key] || String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._]/g, ' ').replace(/^./, (ch) => ch.toUpperCase());
const isId = (v) => v && typeof v === 'object' && v._bsontype === 'ObjectId';
const hidden = (key) => /(^_id$|Id$|Ids$)/.test(key);

function show(v) {
  if (v === null || v === undefined || v === '') return '';
  if (v === true) return 'Yes';
  if (v === false) return 'No';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (isId(v)) return String(v);
  if (Array.isArray(v)) return v.map(show).join(v.some((x) => x && typeof x === 'object') ? ' | ' : ', ');
  if (typeof v === 'object') return Object.entries(v).filter(([k]) => !hidden(k)).map(([k, x]) => `${human(k)}: ${show(x)}`).join(', ');
  return String(v);
}

/** { a: { b: 1 } } -> { 'a.b': 1 }; lists stay together */
const flat = (o, prefix = '', out = {}) => {
  if (!o || typeof o !== 'object') return out;
  for (const [k, v] of Object.entries(o)) {
    if (hidden(k) || ['updatedAt', 'createdAt'].includes(k)) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !isId(v)) flat(v, key, out);
    else out[key] = v;
  }
  return out;
};

/** every field with its old and new value; "changed" marks the ones that differ */
export function compare(log) {
  const full = !!log.full;
  const before = full ? log.full.before || {} : flat(log.before);
  const after = full ? log.full.after || {} : flat(log.after);
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const rows = keys.map((k) => {
    const from = show(before[k]); const to = show(after[k]);
    return { field: full ? k : human(k), before: from, after: to, changed: from !== to };
  }).filter((r) => r.before !== '' || r.after !== '');
  return { full, rows };
}

const actionText = (a) => human(String(a).replace('.', ': ')).replace(/^(\w+): (.*)$/, (_, m, rest) => `${m} ${rest}`);

// names for entries that did not save one
const NAME_SOURCES = {
  book: ['books', 'title'], customer: ['customers', 'name'], supplier: ['suppliers', 'name'], user: ['users', 'name'],
  sale: ['sales', 'invoiceNumber'], invoice: ['sales', 'invoiceNumber'], expense: ['expenses', 'expenseNumber'], payment: ['payments', 'paymentNumber'],
  quotation: ['quotations', 'number'], order: ['orders', 'orderNumber'],
  authors: ['authors', 'name'], translators: ['translators', 'name'], editors: ['editors', 'name'], publishers: ['publishers', 'name'], categories: ['categories', 'name'],
};

async function recordNames(logs) {
  const c = getCollections();
  const names = new Map();
  await Promise.all(Object.entries(NAME_SOURCES).map(async ([type, [col, key]]) => {
    const ids = logs.filter((l) => !l.label && l.entityType === type && isId(l.entityId)).map((l) => l.entityId);
    if (!ids.length) return;
    for (const r of await c[col].find({ _id: { $in: ids } }, { projection: { [key]: 1 } }).toArray()) names.set(`${type}:${r._id}`, r[key]);
  }));
  return names;
}

async function toRows(logs, user) {
  const names = await recordNames(logs);
  const seeCost = hasPermission(user, P.PROFIT_VIEW);
  return logs.map((l) => {
    const { full, rows } = compare(l);
    const values = seeCost ? rows : rows.filter((r) => !/cost/i.test(r.field));
    return {
      _id: l._id, at: l.createdAt, who: l.actorSnapshot?.name || (l.actorId ? '' : 'System'), role: (l.actorSnapshot?.role || '').replace(/_/g, ' '),
      action: actionText(l.action), record: l.label || names.get(`${l.entityType}:${l.entityId}`) || l.after?.name || l.after?.title || l.before?.name || '',
      reason: l.reason || '', full, values, changes: values.filter((r) => r.changed),
    };
  });
}

async function filterFor(q, user) {
  const group = REPORT_GROUPS[q.group] || REPORT_GROUPS.books;
  const and = [group.match];
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); and.push({ createdAt: { $gte: start, $lt: end } }); }
  // "Limited" access: only the person's own actions
  if (!hasPermission(user, P.AUDIT_VIEW)) and.push({ actorId: user._id });
  const term = String(q.q || '').trim();
  if (term) {
    const rx = new RegExp(escapeRegex(term), 'i');
    const c = getCollections();
    const found = await Promise.all([['books', 'title'], ['customers', 'name'], ['suppliers', 'name'], ['users', 'name'], ['sales', 'invoiceNumber'], ['expenses', 'expenseNumber']]
      .map(([col, key]) => c[col].find({ [key]: rx }, { projection: { _id: 1 } }).limit(200).toArray()));
    and.push({ $or: [{ label: rx }, { reason: rx }, { 'actorSnapshot.name': rx }, { 'full.before.Name': rx }, { 'full.after.Name': rx }, { entityId: { $in: found.flat().map((r) => toObjectId(r._id)) } }] });
  }
  return { filter: { $and: and }, title: group.label };
}

export async function auditReport(q, user) {
  const { auditLogs } = getCollections();
  const { page, limit, skip } = paging(q, 25);
  const { filter } = await filterFor(q, user);
  const [logs, total] = await Promise.all([
    auditLogs.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    auditLogs.countDocuments(filter),
  ]);
  return { items: await toRows(logs, user), total, page, pages: Math.ceil(total / limit) };
}

export const EXPORT_LIMIT = 2000; // keeps the file small enough to be sent from Vercel

export async function auditWorkbook(q, user) {
  const { auditLogs } = getCollections();
  const { filter, title } = await filterFor(q, user);
  const [logs, total] = await Promise.all([auditLogs.find(filter).sort({ createdAt: -1 }).limit(EXPORT_LIMIT).toArray(), auditLogs.countDocuments(filter)]);
  const rows = await toRows(logs, user);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const marked = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2A8' } };
  const sheet = (name, columns) => {
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = columns.map(([header, width]) => ({ header, key: header, width, style: { alignment: { wrapText: true, vertical: 'top' } } }));
    ws.getRow(1).font = { bold: true };
    return ws;
  };
  const head = [['No.', 6], ['Date & time', 20], ['Changed by', 20], ['Action', 24], ['Record', 34]];
  const changes = sheet('Changes', [...head, ['Field', 22], ['Old value', 40], ['New value', 40], ['Reason', 30]]);
  const full = sheet('Full values', [...head, ['Field', 22], ['Before', 40], ['After', 40], ['Changed?', 10]]);
  rows.forEach((r, i) => {
    const base = { 'No.': i + 1, 'Date & time': new Date(r.at.getTime() + 6 * 3600000).toISOString().slice(0, 16).replace('T', ' '), 'Changed by': r.who, 'Action': r.action, 'Record': r.record };
    for (const v of r.changes.length ? r.changes : [{ field: '', before: '', after: '' }]) changes.addRow({ ...base, 'Field': v.field, 'Old value': v.before, 'New value': v.after, 'Reason': r.reason });
    for (const v of r.values) {
      const row = full.addRow({ ...base, 'Field': v.field, 'Before': v.before, 'After': v.after, 'Changed?': v.changed ? 'YES' : '' });
      if (v.changed) ['Field', 'Before', 'After', 'Changed?'].forEach((k) => { row.getCell(k).fill = marked; });
    }
  });
  if (total > EXPORT_LIMIT) changes.addRow({ 'Record': `Only the newest ${EXPORT_LIMIT} of ${total} entries are here. Choose a shorter date range for the rest.` });
  return { title, buffer: await wb.xlsx.writeBuffer() };
}
