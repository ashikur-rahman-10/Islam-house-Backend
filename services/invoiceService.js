import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, paging, randomToken, sha256 } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { getSettings } from './settingsService.js';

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
  const { sales, payments } = getCollections();
  const s = await sales.findOne({ invoiceNumber, ...ownerFilter(user) });
  if (!s) throw new AppError(404, 'Invoice not found');
  const pays = await payments.find({ invoiceId: s._id }).sort({ receivedAt: 1 }).toArray();
  const settings = await getSettings();
  return {
    invoice: s,
    payments: pays.map(({ idempotencyKey, ...p }) => p),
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
