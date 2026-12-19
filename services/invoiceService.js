import { nextSequence } from './counterService.js';
import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, paging, randomToken, sha256 } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { fillMrp } from '../utils/mrp.js';
import { getSettings } from './settingsService.js';
import { checkInvoiceEdit } from '../config/invoiceEdit.js';
import { editBlocker } from './saleEditService.js';

/** QR token: raw token goes in the QR URL, only its hash is stored */
export async function issueToken(invoiceId, { session } = {}) {
  const token = randomToken();
  await getCollections().invoiceAccessTokens.insertOne(
    { invoiceId, tokenHash: sha256(token), status: 'active', createdAt: new Date(), expiresAt: null }, { session },
  );
  return token;
}

const mask = (name = '') => (name ? `${name.slice(0, 1)}${'*'.repeat(Math.max(2, name.length - 1))}` : '');

/** Public QR page: limited, non-sensitive data only */
export async function verifyToken(token) {
  const { invoiceAccessTokens, sales } = getCollections();
  const t = await invoiceAccessTokens.findOne({ tokenHash: sha256(token), status: 'active' });
  if (!t || (t.expiresAt && t.expiresAt < new Date())) throw new AppError(404, 'Invalid or expired invoice link');
  const s = await sales.findOne({ _id: t.invoiceId });
  if (!s) throw new AppError(404, 'Invoice not found');
  const settings = await getSettings();
  return {
    valid: true, company: settings.company.name, invoiceNumber: s.invoiceNumber, date: s.finalizedAt,
    grandTotal: s.grandTotal, paymentStatus: s.paymentStatus, currency: settings.currency,
    customer: mask(s.customerSnapshot?.name),
    items: s.items.map((i) => ({ title: i.titleSnapshot, quantity: i.quantity, lineTotal: i.lineTotal })),
  };
}

const ownerFilter = (user) => (hasPermission(user, P.SALES_VIEW_ALL) ? {} : { salesExecutiveId: user._id });

export async function getInvoice(invoiceNumber, user) {
  const { sales, payments, customers, accounts, books } = getCollections();
  const s = await sales.findOne({ invoiceNumber, ...ownerFilter(user) });
  if (!s) throw new AppError(404, 'Invoice not found');
  const pays = await payments.find({ invoiceId: s._id }).sort({ receivedAt: 1 }).toArray();
  const settings = await getSettings();
  // short customer number (1, 2, 3 ...) printed on the invoice; given the first time a customer's invoice is opened
  let customerCode = null;
  if (s.customerId) {
    const c = await customers.findOne({ _id: s.customerId }, { projection: { code: 1 } });
    if (c && !c.code) {
      const code = await nextSequence('customer');
      await customers.updateOne({ _id: c._id, code: { $exists: false } }, { $set: { code } });
      customerCode = (await customers.findOne({ _id: c._id }, { projection: { code: 1 } }))?.code ?? code;
    } else customerCode = c?.code ?? null;
  }
  const accs = await accounts.find({ _id: { $in: pays.map((p) => p.accountId).filter(Boolean) } }, { projection: { name: 1 } }).toArray();
  const accName = new Map(accs.map((a) => [String(a._id), a.name]));
  // invoices made before MRP was saved: take the book's price now and save it on the invoice, so it is fixed from here on
  if (s.items.some((i) => i.mrpSnapshot === undefined || i.mrpSnapshot === null)) {
    const bs = await books.find({ _id: { $in: s.items.map((i) => i.bookId) } }, { projection: { sellingPrice: 1 } }).toArray();
    const { items: filled, changes } = fillMrp(s.items, new Map(bs.map((b) => [String(b._id), b.sellingPrice])));
    if (changes.length) {
      await sales.updateOne({ _id: s._id }, { $set: Object.fromEntries(changes.map((c) => [`items.${c.index}.mrpSnapshot`, c.mrp])) });
      s.items = filled;
    }
  }
  // does the Edit button show? (the server checks again when the edit is sent)
  let edit = { allowed: false };
  if (hasPermission(user, P.INVOICES_EDIT)) {
    const gate = checkInvoiceEdit({ user, sale: s });
    const blocked = gate.ok ? await editBlocker(s) : null;
    edit = { allowed: gate.ok && !blocked, note: blocked || (gate.ok ? '' : gate.error), until: gate.until || null };
  }
  return {
    invoice: s,
    edit,
    customerCode,
    soldBy: s.employeeSnapshot?.username || s.employeeSnapshot?.name || '',
    payments: pays.map(({ idempotencyKey, ...p }) => ({ ...p, accountName: accName.get(String(p.accountId)) || '' })),
    company: settings.company, currency: settings.currency, invoiceSettings: settings.invoice, catalog: { itemName: settings.catalog.itemName, codeLabel: settings.catalog.codeLabel },
  };
}

export async function listInvoices(q, user) {
  const { sales } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = { ...ownerFilter(user) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q.trim()), 'i');
    filter.$or = [{ invoiceNumber: rx }, { 'customerSnapshot.name': rx }, { 'customerSnapshot.phone': rx }];
  }
  if (q.dueOnly === 'true') filter.dueAmount = { $gt: 0 };
  if (q.channel) filter.saleChannel = q.channel;
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.finalizedAt = { $gte: start, $lt: end }; }
  const [items, total] = await Promise.all([
    sales.find(filter, { projection: { items: 0 } }).sort({ finalizedAt: -1 }).skip(skip).limit(limit).toArray(),
    sales.countDocuments(filter),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}
