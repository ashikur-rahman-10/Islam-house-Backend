import { getCollections, runInTransaction } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { paging, scopedKey } from '../utils/helpers.js';
import { landedUnitCosts, round2, toCents, fromCents } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { receiveBatch } from './batchService.js';
import { recordMoney, resolveAccount } from './accountService.js';
import { logAudit } from './auditService.js';
import { getSettings } from './settingsService.js';

export async function payNow({ supplierId, purchase = null, amount, method, accountId, reference, user, session, jobId = null, lineId = null }) {
  const { supplierPayments, purchases } = getCollections();
  amount = round2(amount);
  if (!(amount > 0)) throw new AppError(400, 'Payment amount must be greater than zero');
  if (method !== 'cash' && !String(reference || '').trim()) throw new AppError(400, 'A transaction reference is required for non-cash payments');
  const account = await resolveAccount(method, accountId, { session });

  if (purchase) {
    const res = await purchases.findOneAndUpdate(
      { _id: purchase._id, status: { $ne: 'cancelled' }, $expr: { $lte: [amount, { $subtract: ['$totalCost', '$paidAmount'] }] } },
      [{ $set: { paidAmount: { $round: [{ $add: ['$paidAmount', amount] }, 2] } } },
       { $set: { dueAmount: { $round: [{ $subtract: ['$totalCost', '$paidAmount'] }, 2] } } }],
      { session, returnDocument: 'after' },
    );
    if (!res) throw new AppError(400, 'Payment is more than the amount due on this purchase');
  }
  const { number } = await nextNumber('supplier-payment', 'SPAY', { session });
  const now = new Date();
  const doc = {
    paymentNumber: number, supplierId, purchaseId: purchase?._id ?? null, jobId, lineId, amount, method, accountId: account._id,
    reference: reference || '', paidBy: user._id, paidAt: now, createdAt: now,
  };
  const { insertedId } = await supplierPayments.insertOne(doc, { session });
  doc._id = insertedId;
  await recordMoney({ accountId: account._id, direction: 'out', amount, transactionType: 'supplier_payment', referenceType: 'supplierPayment', referenceId: insertedId, userId: user._id, session });
  return doc;
}

/** Ordering alone does NOT change stock - receiving does. With receiveNow the purchase is created AND received in one step. */
export async function createPurchase({ user, body }) {
  const { purchases, suppliers, books } = getCollections();
  const key = scopedKey(user, body.requestId);
  const { doc, duplicate } = await withIdempotency(purchases, key, () => runInTransaction(async (session) => {
    const supplier = await suppliers.findOne({ _id: body.supplierId, status: 'active' }, { session });
    if (!supplier) throw new AppError(404, 'Supplier not found');
    const ids = body.items.map((i) => String(i.bookId));
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'Each item may appear once per purchase');
    const found = await books.countDocuments({ _id: { $in: body.items.map((i) => i.bookId) } }, { session });
    if (found !== ids.length) throw new AppError(400, 'Unknown item in purchase');

    // shops that track expiry (medicine) must enter an expiry date for every line
    if ((await getSettings({ session })).catalog?.trackExpiry && body.items.some((i) => !i.expiryDate)) {
      throw new AppError(400, 'Enter an expiry date for every item (expiry tracking is on)');
    }
    const items = body.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity, unitCost: i.unitCost, lineTotal: round2(i.quantity * i.unitCost), expiryDate: i.expiryDate || null }));
    const subtotal = fromCents(items.reduce((s, i) => s + toCents(i.lineTotal), 0));
    const additionalCost = round2(body.additionalCost || 0);
    const totalCost = round2(subtotal + additionalCost);
    const { number } = await nextNumber('purchase', 'PUR', { session });
    const now = new Date();
    const purchase = {
      purchaseNumber: number, supplierId: supplier._id, items, subtotal, additionalCost, totalCost,
      paidAmount: 0, dueAmount: totalCost, status: 'ordered', note: body.note || '',
      createdBy: user._id, receivedAt: null, createdAt: now, ...(key && { idempotencyKey: key }),
    };
    const { insertedId } = await purchases.insertOne(purchase, { session });
    purchase._id = insertedId;
    if (body.payment?.amount > 0) {
      await payNow({ supplierId: supplier._id, purchase, ...body.payment, reference: body.payment.reference, user, session });
    }
    // all or nothing: if any line cannot be received (for example a combo, which holds no stock of its own) nothing is saved
    if (body.receiveNow === true) await receiveInSession({ user, purchaseId: insertedId, session });
    return purchases.findOne({ _id: insertedId }, { session });
  }));
  return { purchase: doc, duplicate };
}

/** Receiving adds stock and updates the book's weighted-average cost. Idempotent: a purchase can only be received once. */
export async function receivePurchase({ user, purchaseId }) {
  return runInTransaction((session) => receiveInSession({ user, purchaseId, session }));
}

async function receiveInSession({ user, purchaseId, session }) {
  const { purchases, books } = getCollections();
  {
    const p = await purchases.findOneAndUpdate(
      { _id: purchaseId, status: 'ordered' },
      { $set: { status: 'received', receivedAt: new Date(), receivedBy: user._id } },
      { session, returnDocument: 'after' },
    );
    if (!p) throw new AppError(409, 'Purchase not found or already received/cancelled');
    const landed = landedUnitCosts(p.items, p.additionalCost);
    // one NEW batch per line: earlier batches and their costs are never touched
    for (const [idx, it] of [...p.items.entries()].sort((a, b) => String(a[1].bookId).localeCompare(String(b[1].bookId)))) {
      await receiveBatch({ bookId: it.bookId, purchase: p, supplierId: p.supplierId, quantity: it.quantity, unitCost: it.unitCost, landedUnitCost: landed[idx], expiryDate: it.expiryDate, userId: user._id, session });
      // books.purchaseCost is only the "latest landed cost" shown in the catalog; COGS always uses batch costs
      await books.updateOne({ _id: it.bookId }, { $set: { purchaseCost: landed[idx], updatedAt: new Date() } }, { session });
    }
    await logAudit({ actorId: user._id, action: 'purchase.received', entityType: 'purchase', entityId: p._id, after: { purchaseNumber: p.purchaseNumber, totalCost: p.totalCost } }, { session });
    return p;
  }
}

export async function cancelPurchase({ user, purchaseId, reason }) {
  const { purchases } = getCollections();
  const p = await purchases.findOne({ _id: purchaseId });
  if (!p) throw new AppError(404, 'Purchase not found');
  if (p.status !== 'ordered') throw new AppError(409, 'Only an ordered (not received) purchase can be cancelled');
  if (p.paidAmount > 0) throw new AppError(409, 'This purchase already has supplier payments');
  const r = await purchases.updateOne({ _id: purchaseId, status: 'ordered' }, { $set: { status: 'cancelled', cancelReason: reason || '' } });
  if (!r.modifiedCount) throw new AppError(409, 'Purchase status changed');
  await logAudit({ actorId: user._id, action: 'purchase.cancelled', entityType: 'purchase', entityId: purchaseId, reason });
  return { ok: true };
}

export async function paySupplier({ user, body }) {
  const { purchases, suppliers } = getCollections();
  return runInTransaction(async (session) => {
    const supplier = await suppliers.findOne({ _id: body.supplierId }, { session });
    if (!supplier) throw new AppError(404, 'Supplier not found');
    let purchase = null;
    if (body.purchaseId) {
      purchase = await purchases.findOne({ _id: body.purchaseId, supplierId: body.supplierId }, { session });
      if (!purchase) throw new AppError(404, 'Purchase not found for this supplier');
    }
    return payNow({ supplierId: supplier._id, purchase, amount: body.amount, method: body.method, accountId: body.accountId, reference: body.reference, user, session });
  });
}

export async function listPurchases(q) {
  const { purchases } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = {};
  if (q.status) filter.status = q.status;
  if (q.supplierId) filter.supplierId = q.supplierId;
  const [items, total] = await Promise.all([
    purchases.aggregate([
      { $match: filter }, { $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: { from: 'suppliers', localField: 'supplierId', foreignField: '_id', as: 'supplier', pipeline: [{ $project: { name: 1 } }] } },
      { $addFields: { supplier: { $first: '$supplier' } } },
    ]).toArray(),
    purchases.countDocuments(filter),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

/**
 * outstanding = opening balance + received purchases + production-job costs billed by that vendor - money paid - discounts the vendor agreed to waive.
 * A NEGATIVE outstanding means we paid them in advance (they owe us goods or money): it is kept visible as `advance`, never hidden.
 * Pass { supplierId } to get one supplier only.
 */
export async function supplierBalances({ supplierId } = {}) {
  const { suppliers, purchases, supplierPayments, productionJobs, supplierBills } = getCollections();
  const one = supplierId ? { supplierId } : {};
  const [list, bought, paid, jobs, manual] = await Promise.all([
    suppliers.find(supplierId ? { _id: supplierId } : {}).sort({ name: 1 }).toArray(),
    purchases.aggregate([{ $match: { status: 'received', ...one } }, { $group: { _id: '$supplierId', total: { $sum: '$totalCost' }, bills: { $sum: 1 } } }]).toArray(),
    supplierPayments.aggregate([{ $match: one }, { $group: { _id: '$supplierId', total: { $sum: '$amount' }, discount: { $sum: { $ifNull: ['$discount', 0] } }, count: { $sum: 1 }, last: { $max: '$paidAt' } } }]).toArray(),
    productionJobs.aggregate([{ $match: { status: { $ne: 'cancelled' } } }, { $unwind: '$lines' }, ...(supplierId ? [{ $match: { 'lines.vendorId': supplierId } }] : []), { $group: { _id: '$lines.vendorId', total: { $sum: '$lines.amount' }, bills: { $sum: 1 } } }]).toArray(),
    supplierBills.aggregate([{ $match: one }, { $group: { _id: '$supplierId', total: { $sum: '$amount' }, bills: { $sum: 1 } } }]).toArray(),
  ]);
  const m = new Map(manual.map((x) => [String(x._id), x]));
  const b = new Map(bought.map((x) => [String(x._id), x]));
  const p = new Map(paid.map((x) => [String(x._id), x]));
  const j = new Map(jobs.map((x) => [String(x._id), x]));
  return list.map((s) => {
    const k = String(s._id);
    const purchased = round2((b.get(k)?.total || 0) + (j.get(k)?.total || 0) + (m.get(k)?.total || 0)); // purchases + production work + bills entered on the vendor payment page
    const discount = round2(p.get(k)?.discount || 0);
    const outstanding = round2((s.openingBalance || 0) + purchased - (p.get(k)?.total || 0) - discount);
    return {
      ...s, purchased, productionCost: round2(j.get(k)?.total || 0), paid: p.get(k)?.total || 0, discount, outstanding, owed: Math.max(0, outstanding), advance: Math.max(0, -outstanding),
      manualBillsTotal: round2(m.get(k)?.total || 0), billCount: (b.get(k)?.bills || 0) + (j.get(k)?.bills || 0) + (m.get(k)?.bills || 0), paymentCount: p.get(k)?.count || 0, lastPaymentAt: p.get(k)?.last || null,
    };
  });
}
