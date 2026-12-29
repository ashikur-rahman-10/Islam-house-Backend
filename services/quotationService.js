import { addressRegexes } from '../utils/search.js';
import { assertNotBelowCost } from './priceFloor.js';
import { itemCosts } from './costService.js';
import { getCollections, runInTransaction } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { effectiveStatus, nextStatus, mayApprove, isEditable, RELEASE_ON } from '../config/quotationFlow.js';
import { releaseInSession, releaseExpiredReservations } from './quotationReservation.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { scopedKey, paging } from '../utils/helpers.js';
import { computeSaleTotals } from './financeMath.js';
import { resolveDiscounts } from './discountPolicy.js';
import { priceFor } from './pricing.js';
import { effectivePrice } from './bookService.js';
import { nextNumber } from './counterService.js';
import { getSettings } from './settingsService.js';
import { featureEnabled } from './featureService.js';
import { addressSnapshot } from './customerService.js';
import { finalizeSale } from './salesService.js';
import { logAudit } from './auditService.js';

const canSeeAll = (user) => hasPermission(user, P.QUOTATIONS_VIEW_ALL);
const owns = (user, q) => String(q.createdBy) === String(user._id);

async function load(id, user, { session } = {}) {
  const q = await getCollections().quotations.findOne({ _id: id }, { session });
  if (!q || (!canSeeAll(user) && !owns(user, q))) throw new AppError(404, 'Quotation not found');
  return q;
}

/** Builds price-snapshot lines + totals. Prices come from the database (or a price list), never from the client. */
async function buildContent({ body, user, session }) {
  const { books, customers } = getCollections();
  const priceList = body.priceList || 'retail';
  if (priceList === 'wholesale') {
    if (!(await featureEnabled('wholesale'))) throw new AppError(403, 'This feature is turned off');
    if (!hasPermission(user, P.PRICING_WHOLESALE)) throw new AppError(403, 'You are not allowed to use wholesale prices');
  }
  const ids = body.items.map((i) => String(i.bookId));
  if (new Set(ids).size !== ids.length) throw new AppError(400, 'Each item may appear only once; increase the quantity instead');
  const docs = await books.find({ _id: { $in: body.items.map((i) => i.bookId) } }, { session }).toArray();
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const lines = body.items.map((i) => {
    const b = byId.get(String(i.bookId));
    if (!b) throw new AppError(404, 'An item no longer exists');
    if (['archived', 'inactive'].includes(b.status)) throw new AppError(409, `"${b.title}" is not available`);
    const listPrice = priceFor(b, priceList, effectivePrice);
    let unitPrice = listPrice;
    if (i.unitPriceOverride !== undefined && i.unitPriceOverride !== listPrice) {
      if (!hasPermission(user, P.PRICING_OVERRIDE)) throw new AppError(403, 'You are not allowed to change a price');
      unitPrice = i.unitPriceOverride;
    }
    return { bookId: b._id, quantity: i.quantity, unitPrice, listPrice, discountAmount: i.discountAmount || 0, discountPercent: i.discountPercent || 0, titleSnapshot: b.title, skuSnapshot: b.sku };
  });
  const settings = await getSettings({ session });
  const d = resolveDiscounts({
    lines, orderDiscount: body.orderDiscount, orderDiscountPercent: body.orderDiscountPercent,
    canApply: hasPermission(user, P.DISCOUNTS_APPLY), canApprove: hasPermission(user, P.DISCOUNTS_APPROVE),
    maxPercent: settings.pos?.maxDiscountPercent ?? 10,
  });
  if (!d.ok) throw new AppError(d.status, d.error);
  const totals = computeSaleTotals({ lines: d.lines.map((l) => ({ ...l, costTotal: 0 })), orderDiscount: d.orderDiscount });
  const costs = await itemCosts(docs);
  assertNotBelowCost(totals.items.map((i) => ({ title: i.titleSnapshot, lineTotal: i.lineTotal, cost: (costs.get(String(i.bookId)) || 0) * i.quantity })), d.orderDiscount);

  let customerId = null; let snapshot = { name: body.customerName || '', phone: body.customerPhone || '', address: body.customerAddress || '' };
  if (body.customerId) {
    const c = await customers.findOne({ _id: body.customerId }, { session });
    if (!c) throw new AppError(404, 'Customer not found');
    customerId = c._id;
    snapshot = { name: c.name, phone: c.phone, address: addressSnapshot(c, 0) };
  }
  if (!customerId && !snapshot.name.trim()) throw new AppError(400, 'Choose a customer or type the name of the person you are quoting');
  return {
    priceList, customerId, customerSnapshot: snapshot, lines: d.lines, orderDiscount: d.orderDiscount,
    totals: { subtotal: totals.subtotal, discountTotal: totals.discountTotal, grandTotal: totals.grandTotal },
    validUntil: body.validUntil, notes: body.notes || '',
  };
}

export async function createQuotation({ user, body }) {
  const { quotations } = getCollections();
  const key = scopedKey(user, body.requestId);
  const { doc, duplicate } = await withIdempotency(quotations, key, () => runInTransaction(async (session) => {
    const content = await buildContent({ body, user, session });
    const settings = await getSettings({ session });
    const { number } = await nextNumber('quotation', settings.quotationPrefix || 'QT', { session });
    const now = new Date();
    const q = {
      number, status: 'draft', ...content, convertedSaleId: null, idempotencyKey: key, createdBy: user._id, createdByName: user.name,
      history: [{ status: 'draft', by: user._id, at: now, note: 'Created' }], createdAt: now, updatedAt: now,
    };
    const { insertedId } = await quotations.insertOne(q, { session });
    q._id = insertedId;
    await logAudit({ actorId: user._id, action: 'quotation.created', entityType: 'quotation', entityId: insertedId, after: { number, grandTotal: q.totals.grandTotal } }, { session });
    return q;
  }));
  return { quotation: doc, duplicate };
}

export async function updateQuotation({ user, id, body }) {
  const { quotations } = getCollections();
  const q = await load(id, user);
  if (!isEditable(q)) throw new AppError(409, 'Only draft quotations can be edited. Withdraw it from approval first.');
  if (!owns(user, q) && !hasPermission(user, P.QUOTATIONS_APPROVE)) throw new AppError(403, 'You can only edit your own quotations');
  const content = await buildContent({ body, user });
  const res = await quotations.updateOne({ _id: id, status: 'draft' }, { $set: { ...content, updatedAt: new Date() } });
  if (!res.matchedCount) throw new AppError(409, 'The quotation changed while you were editing');
  await logAudit({ actorId: user._id, action: 'quotation.updated', entityType: 'quotation', entityId: id, before: { grandTotal: q.totals.grandTotal }, after: { grandTotal: content.totals.grandTotal } });
  return quotations.findOne({ _id: id });
}

const AUDIT = { submit: 'submitted', withdraw: 'withdrawn', approve: 'approved', decline: 'declined', accept: 'accepted', reject: 'rejected', cancel: 'cancelled' };

export async function transition({ user, id, action, reason = '' }) {
  const { quotations } = getCollections();
  let q = await load(id, user);
  const now = new Date();

  // persist expiry the first time anyone touches an expired quotation
  if (effectiveStatus(q, now) === 'expired' && q.status !== 'expired') {
    await runInTransaction(async (session) => {
      await quotations.updateOne({ _id: id, status: q.status }, { $set: { status: 'expired', updatedAt: now }, $push: { history: { status: 'expired', by: null, at: now, note: 'Valid-until date passed' } } }, { session });
      await releaseInSession(q, { session, note: 'Valid-until date passed' });
    });
    q = await quotations.findOne({ _id: id });
  }
  const step = nextStatus(q, action, now);
  if (!step.ok) throw new AppError(409, step.error);

  if (action === 'approve' || action === 'decline') {
    if (!mayApprove(user, q, hasPermission(user, P.QUOTATIONS_APPROVE))) throw new AppError(403, 'You cannot approve this quotation (you need approval permission and cannot approve your own)');
  } else if (!owns(user, q) && !hasPermission(user, P.QUOTATIONS_APPROVE)) {
    throw new AppError(403, 'Only the creator or an approver can do this');
  }
  if ((action === 'decline' || action === 'reject') && !reason.trim()) throw new AppError(400, 'Please give a reason');

  const set = { status: step.to, updatedAt: now };
  if (action === 'approve') Object.assign(set, { approvedBy: user._id, approvedAt: now });
  if (action === 'accept') set.acceptedAt = now;
  if (reason) set.statusReason = reason;
  const apply = async (session) => {
    const res = await quotations.updateOne({ _id: id, status: step.from }, { $set: set, $push: { history: { status: step.to, by: user._id, at: now, note: reason } } }, { session });
    if (!res.matchedCount) throw new AppError(409, 'The quotation was changed by someone else. Reload and try again.');
    if (q.reservation && RELEASE_ON.includes(step.to)) await releaseInSession(q, { session, userId: user._id, note: `Stock released (${step.to})` });
  };
  if (q.reservation && RELEASE_ON.includes(step.to)) await runInTransaction(apply); else await apply();
  await logAudit({ actorId: user._id, action: `quotation.${AUDIT[action]}`, entityType: 'quotation', entityId: id, before: { status: step.from }, after: { status: step.to }, reason });
  return quotations.findOne({ _id: id });
}

/**
 * Accepted quotation -> invoice. Prices are the quotation's snapshot (not today's prices).
 * Safe to call twice: the status claim and the idempotency key both make a second invoice impossible.
 */
export async function convertQuotation({ user, id, body = {} }) {
  const { quotations, sales, customers } = getCollections();
  const q0 = await load(id, user);
  const key = `quotation-convert:${id}`;
  const canVerify = hasPermission(user, P.PAYMENTS_COLLECT);
  let token = null;
  const { doc, duplicate } = await withIdempotency(sales, key, () => runInTransaction(async (session) => {
    const now = new Date();
    const q = await quotations.findOne({ _id: id }, { session });
    if (q.convertedSaleId) throw new AppError(409, 'This quotation was already converted to an invoice');
    const step = nextStatus(q, 'convert', now);
    if (!step.ok) throw new AppError(409, step.error);
    // claim first: a concurrent conversion hits a write conflict or matches nothing
    const claim = await quotations.updateOne({ _id: id, status: 'accepted', convertedSaleId: null }, { $set: { status: 'converted', convertedAt: now, convertedBy: user._id, updatedAt: now }, $push: { history: { status: 'converted', by: user._id, at: now, note: '' } } }, { session });
    if (!claim.matchedCount) throw new AppError(409, 'This quotation was already converted');

    let customer = null;
    if (q.customerId) {
      customer = await customers.findOne({ _id: q.customerId }, { session });
      if (!customer) throw new AppError(404, 'The customer of this quotation no longer exists');
    }
    const lines = q.lines.map((l) => ({ bookId: l.bookId, quantity: l.quantity, unitPrice: l.unitPrice, discountAmount: l.discountAmount, titleSnapshot: l.titleSnapshot, skuSnapshot: l.skuSnapshot }));
    const r = await finalizeSale({
      session, channel: 'offline', customer, addressText: q.customerSnapshot?.address || '', lines, orderDiscount: q.orderDiscount,
      payments: body.payments || [], user, salesExecutiveId: q.createdBy, canVerify, idempotencyKey: key,
      reservedAllocations: q.reservation?.allocations || null, // held stock is consumed, never deducted twice
    });
    token = r.verifyToken;
    await quotations.updateOne({ _id: id }, { $set: { convertedSaleId: r.sale._id, reservation: null } }, { session });
    await sales.updateOne({ _id: r.sale._id }, { $set: { quotationId: id, quotationNumber: q.number } }, { session });
    await logAudit({ actorId: user._id, action: 'quotation.converted', entityType: 'quotation', entityId: id, after: { saleId: r.sale._id, invoice: r.sale.invoiceNumber } }, { session });
    return r.sale;
  }));
  return { sale: doc, verifyToken: token, duplicate, quotationNumber: q0.number };
}

export async function listQuotations({ user, query }) {
  const { quotations } = getCollections();
  try { if (await featureEnabled('quotationReservation')) await releaseExpiredReservations(); } catch (e) { console.error('reservation sweep failed', e.message); }
  const { page, limit, skip } = paging(query, 20);
  const filter = {};
  if (!canSeeAll(user)) filter.createdBy = user._id;
  if (query.status) filter.status = String(query.status);
  const term = String(query.q || '').trim();
  if (term) filter.$or = [{ number: { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }, { 'customerSnapshot.name': { $regex: term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' } }];
  const words = addressRegexes(term);
  if (words.length) filter.$or.push({ $and: words.map((w) => ({ 'customerSnapshot.address': w })) });
  const [items, total] = await Promise.all([
    quotations.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    quotations.countDocuments(filter),
  ]);
  const now = new Date();
  return { items: items.map((q) => ({ ...q, status: effectiveStatus(q, now) })), total, page, pages: Math.ceil(total / limit) };
}

export async function getQuotation({ user, id }) {
  const q = await load(id, user);
  return { ...q, status: effectiveStatus(q, new Date()) };
}
