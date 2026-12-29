import { nextSequence } from './counterService.js';
import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, paging, randomToken, sha256 } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';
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
  // what else this customer still owes, printed on the invoice (old software dues included)
  const otherDues = s.customerId
    ? (await sales.find({ customerId: s.customerId, _id: { $ne: s._id }, dueAmount: { $gt: 0 }, status: { $ne: 'cancelled' } },
      { projection: { _id: 0, invoiceNumber: 1, finalizedAt: 1, openingDate: 1, dueAmount: 1 } }).sort({ finalizedAt: 1, openingDate: 1 }).toArray())
      .map((d) => ({ invoiceNumber: d.invoiceNumber, date: d.finalizedAt || d.openingDate || null, due: d.dueAmount }))
    : [];

  return {
    invoice: s,
    otherDues,
    edit,
    customerCode,
    soldBy: s.employeeSnapshot?.username || s.employeeSnapshot?.name || '',
    payments: pays.map(({ idempotencyKey, ...p }) => ({ ...p, accountName: accName.get(String(p.accountId)) || '' })),
    company: settings.company, currency: settings.currency, invoiceSettings: settings.invoice, catalog: { itemName: settings.catalog.itemName, codeLabel: settings.catalog.codeLabel },
  };
}

// money taken after the sale itself. The settlement marks it; older records are told apart by the time.
const isDueCollection = (p, sale) => p.dueCollection || !sale.finalizedAt || p.receivedAt - sale.finalizedAt > 60000;

/**
 * The two never share money:
 * paid      = sold in the period and paid in full at the time of sale (never had a due that was collected later).
 * collected = due money received in the period, whatever the invoice's own date.
 * Only verified, not reversed payments count.
 */
async function moneyInPeriod(base, range) {
  const { sales, payments } = getCollections();
  const good = { paymentType: 'collection', verificationStatus: 'verified', isReversed: { $ne: true } };
  const fields = { _id: 0, invoiceId: 1, amount: 1, receivedAt: 1, dueCollection: 1 };
  const byInvoice = (rows) => {
    const map = new Map();
    for (const p of rows) map.set(String(p.invoiceId), [...(map.get(String(p.invoiceId)) || []), p]);
    return map;
  };
  const sum = (list) => round2(list.reduce((t, p) => t + p.amount, 0));

  // full paid at sale
  const sold = await sales.find(
    { $and: [base, { paymentStatus: 'paid', finalizedAt: range ? { $gte: range.start, $lt: range.end } : { $ne: null } }] },
    { projection: { finalizedAt: 1, grandTotal: 1, returnedAmount: 1 } },
  ).toArray();
  const atSale = byInvoice(await payments.find({ ...good, invoiceId: { $in: sold.map((s) => s._id) } }, { projection: fields }).toArray());
  const paid = { ids: [], amount: 0 };
  for (const s of sold) {
    const upFront = sum((atSale.get(String(s._id)) || []).filter((p) => !isDueCollection(p, s)));
    const net = round2((s.grandTotal || 0) - (s.returnedAmount || 0));
    if (net > 0 && upFront >= s.grandTotal) {
      paid.ids.push(s._id);
      paid.amount = round2(paid.amount + net);
    }
  }

  // due collected
  const rows = await payments.find({ ...good, invoiceId: { $ne: null }, ...(range && { receivedAt: { $gte: range.start, $lt: range.end } }) }, { projection: fields }).toArray();
  const inPeriod = byInvoice(rows);
  const found = await sales.find({ $and: [base, { _id: { $in: rows.map((p) => p.invoiceId) } }] }, { projection: { finalizedAt: 1 } }).toArray();
  const collected = { ids: [], amount: 0, byInvoice: new Map() };
  for (const s of found) {
    const due = sum(inPeriod.get(String(s._id)).filter((p) => isDueCollection(p, s)));
    if (due > 0) {
      collected.ids.push(s._id);
      collected.byInvoice.set(String(s._id), due);
      collected.amount = round2(collected.amount + due);
    }
  }
  // partly paid: something has been paid, something is still due (by the invoice's own date)
  const part = await sales.find(
    { $and: [base, { dueAmount: { $gt: 0 }, paidAmount: { $gt: 0 }, finalizedAt: range ? { $gte: range.start, $lt: range.end } : { $ne: null } }] },
    { projection: { paidAmount: 1, dueAmount: 1 } },
  ).toArray();
  const partial = {
    ids: part.map((s) => s._id),
    amount: round2(part.reduce((t, s) => t + s.paidAmount, 0)),
    due: round2(part.reduce((t, s) => t + s.dueAmount, 0)),
  };

  return { paid, collected, partial };
}

export async function listInvoices(q, user) {
  const { sales } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = { ...ownerFilter(user) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q.trim()), 'i');
    filter.$or = [{ invoiceNumber: rx }, { 'customerSnapshot.name': rx }, { 'customerSnapshot.phone': rx }];
  }
  if (q.channel) filter.saleChannel = q.channel;
  const range = q.from && q.to ? dhakaRange(q.from, q.to) : null;
  // the two cards: paid in full at sale, and due money collected in these dates
  const money = await moneyInPeriod({ ...filter }, range);
  const view = { paid: money.paid, collected: money.collected, partial: money.partial }[q.view];
  if (view) filter._id = { $in: view.ids };
  else {
    if (q.dueOnly === 'true') filter.dueAmount = { $gt: 0 };
    if (range) filter.finalizedAt = { $gte: range.start, $lt: range.end };
  }
  const [items, total] = await Promise.all([
    sales.find(filter, { projection: { items: 0 } }).sort({ finalizedAt: -1 }).skip(skip).limit(limit).toArray(),
    sales.countDocuments(filter),
  ]);
  if (q.view === 'collected') for (const i of items) i.collected = money.collected.byInvoice.get(String(i._id)) || 0;
  return {
    items, total, page, pages: Math.ceil(total / limit),
    summary: { paidAmount: money.paid.amount, paidCount: money.paid.ids.length, collectedAmount: money.collected.amount, collectedCount: money.collected.ids.length, partialAmount: money.partial.amount, partialDue: money.partial.due, partialCount: money.partial.ids.length },
  };
}
