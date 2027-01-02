import { nextSequence } from './counterService.js';
import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, paging, randomToken, sha256 } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { addressRegexes } from '../utils/search.js';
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

const dhakaDay = (d) => new Date(d.getTime() + 6 * 3600000).toISOString().slice(0, 10);

/**
 * The payments that belong to the sale itself. When something was paid at the counter, whatever else the customer
 * pays on that same day is part of the same sale. A bill that left the counter fully due has none:
 * everything paid for it later is a due collection.
 */
function salePayments(sale, list) {
  const atSale = list.filter((p) => !isDueCollection(p, sale));
  if (!atSale.length || !sale.finalizedAt) return new Set(atSale);
  return new Set([...atSale, ...list.filter((p) => dhakaDay(p.receivedAt) === dhakaDay(sale.finalizedAt))]);
}

/**
 * Every payment received in the period goes into exactly ONE place, so that
 *   received = paid + partial + collected (+ advance)
 * always holds and can be checked against the cash of the day.
 *   paid      = money of a sale that was paid in full with the sale (at the counter, or the rest the same day)
 *   partial   = money of a sale that was only partly paid with the sale
 *   collected = money taken later against a due
 *   advance   = paid for an online order that has no invoice yet
 * Only verified, not reversed payments count. Returns paid back are reported separately.
 */
async function moneyInPeriod(base, range) {
  const { sales, payments } = getCollections();
  const good = { paymentType: 'collection', verificationStatus: 'verified', isReversed: { $ne: true } };
  const when = range ? { receivedAt: { $gte: range.start, $lt: range.end } } : {};
  const fields = { invoiceId: 1, amount: 1, method: 1, receivedAt: 1, dueCollection: 1 };
  const add = (a, b) => round2(a + b);

  const received = await payments.find({ ...good, ...when }, { projection: fields }).toArray();
  const found = await sales.find(
    { $and: [base, { _id: { $in: received.filter((p) => p.invoiceId).map((p) => p.invoiceId) } }] },
    { projection: { finalizedAt: 1, grandTotal: 1, dueAmount: 1 } },
  ).toArray();
  // all payments of those invoices: whether a sale was paid in full does not depend on the dates chosen
  const all = await payments.find({ ...good, invoiceId: { $in: found.map((s) => s._id) } }, { projection: fields }).toArray();
  const byInvoice = new Map();
  for (const p of all) byInvoice.set(String(p.invoiceId), [...(byInvoice.get(String(p.invoiceId)) || []), p]);
  const invoices = new Map(found.map((s) => {
    const own = salePayments(s, byInvoice.get(String(s._id)) || []);
    const full = [...own].reduce((t, p) => add(t, p.amount), 0) >= s.grandTotal;
    return [String(s._id), { sale: s, saleIds: new Set([...own].map((p) => String(p._id))), full }];
  }));

  const bucket = () => ({ byInvoice: new Map(), amount: 0, due: 0 });
  const paid = bucket();
  const partial = bucket();
  const collected = bucket();
  const methods = {};
  let advance = 0;
  let total = 0;
  const everything = !Object.keys(base).length; // no search / channel / own-sales limit
  for (const p of received) {
    const inv = p.invoiceId && invoices.get(String(p.invoiceId));
    if (!inv && (p.invoiceId || !everything)) continue; // an invoice this list does not show
    total = add(total, p.amount);
    methods[p.method] = add(methods[p.method] || 0, p.amount);
    if (!inv) { advance = add(advance, p.amount); continue; }
    let to = collected;
    if (inv.saleIds.has(String(p._id))) to = inv.full ? paid : partial;
    const key = String(p.invoiceId);
    if (!to.byInvoice.has(key)) to.due = add(to.due, inv.sale.dueAmount || 0);
    to.byInvoice.set(key, add(to.byInvoice.get(key) || 0, p.amount));
    to.amount = add(to.amount, p.amount);
  }
  for (const b of [paid, partial, collected]) b.ids = [...b.byInvoice.keys()].map((id) => invoices.get(id).sale._id);

  // money given back for returns in the same dates
  const refunds = await payments.find({ paymentType: 'refund', verificationStatus: 'verified', ...when }, { projection: { invoiceId: 1, amount: 1 } }).toArray();
  const visible = everything ? null : new Set((await sales.find({ $and: [base, { _id: { $in: refunds.map((r) => r.invoiceId) } }] }, { projection: { _id: 1 } }).toArray()).map((s) => String(s._id)));
  const refunded = refunds.filter((r) => !visible || visible.has(String(r.invoiceId))).reduce((t, r) => add(t, r.amount), 0);

  return { paid, partial, collected, advance, total, methods, refunded };
}

export async function listInvoices(q, user) {
  const { sales } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = { ...ownerFilter(user) };
  if (q.q) {
    const rx = new RegExp(escapeRegex(q.q.trim()), 'i');
    filter.$or = [{ invoiceNumber: rx }, { 'customerSnapshot.name': rx }, { 'customerSnapshot.phone': rx }, { 'offline.billNumber': rx }];
    const words = addressRegexes(q.q);
    if (words.length) filter.$or.push({ $and: words.map((w) => ({ 'customerSnapshot.address': w })) });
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
    summary: {
      paidAmount: money.paid.amount, paidCount: money.paid.ids.length,
      collectedAmount: money.collected.amount, collectedCount: money.collected.ids.length,
      partialAmount: money.partial.amount, partialDue: money.partial.due, partialCount: money.partial.ids.length,
      advance: money.advance, received: money.total, refunded: money.refunded, methods: money.methods,
    },
  };
}
