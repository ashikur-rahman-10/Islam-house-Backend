import { getCollections, runInTransaction } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { escapeRegex, paging, scopedKey } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { toObjectId } from '../utils/objectId.js';
import { round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { recordMoney, resolveAccount } from './accountService.js';
import { logAudit } from './auditService.js';
import { supplierBalances } from './purchaseService.js';

// Vendor payments are numbered SPAY-26-001 (customer payments are PAY-26-001). The counter never restarts:
// after SPAY-26-150 the first payment of 2027 is SPAY-27-151.
export const VENDOR_PAYMENT_PREFIX = 'SPAY';

/** What one vendor payment does to the amount we owe: money paid plus the waived discount both reduce it */
export const settle = (due, amount, discount) => round2(due - (Number(amount) || 0) - (Number(discount) || 0)) + 0; // + 0 turns -0 into 0

async function names(ids) {
  const uniq = [...new Set(ids.filter(Boolean).map(String))];
  if (!uniq.length) return new Map();
  const rows = await getCollections().users.find({ _id: { $in: uniq.map((x) => toObjectId(x)) } }, { projection: { name: 1 } }).toArray();
  return new Map(rows.map((u) => [String(u._id), u.name]));
}

export async function addSupplierPayment({ user, body }) {
  const { supplierPayments, suppliers } = getCollections();
  const key = scopedKey(user, body.requestId);
  const { doc, duplicate } = await withIdempotency(supplierPayments, key, () => runInTransaction(async (session) => {
    const supplier = await suppliers.findOne({ _id: body.supplierId }, { session });
    if (!supplier) throw new AppError(404, 'Supplier not found');
    const amount = round2(body.amount || 0);
    const discount = round2(body.discount || 0);
    if (!(amount > 0) && !(discount > 0)) throw new AppError(400, 'Enter the amount paid or a discount');
    const method = body.method || 'cash';
    if (amount > 0 && method !== 'cash' && !String(body.reference || '').trim()) throw new AppError(400, 'A transaction reference is required for non-cash payments');
    const [bal] = await supplierBalances({ supplierId: supplier._id });
    const dueBefore = bal.outstanding;
    const account = amount > 0 ? await resolveAccount(method, body.accountId, { session }) : null;
    const { number } = await nextNumber('supplier-payment', VENDOR_PAYMENT_PREFIX, { session });
    const now = new Date();
    const d = {
      paymentNumber: number, supplierId: supplier._id, supplierName: supplier.name,
      billNumber: body.billNumber || '', billDate: body.billDate || null, purchaseId: null, jobId: null, lineId: null,
      amount, discount, method: amount > 0 ? method : 'discount', accountId: account?._id ?? null, reference: body.reference || '', note: body.note || '',
      dueBefore, dueAfter: settle(dueBefore, amount, discount),
      paidBy: user._id, paidAt: now, createdAt: now, ...(key && { idempotencyKey: key }), // paidAt = the day it is saved
    };
    const { insertedId } = await supplierPayments.insertOne(d, { session });
    d._id = insertedId;
    if (amount > 0) await recordMoney({ accountId: account._id, direction: 'out', amount, transactionType: 'supplier_payment', referenceType: 'supplierPayment', referenceId: insertedId, userId: user._id, session });
    await logAudit({ actorId: user._id, action: 'supplier_payment.added', entityType: 'supplier_payment', entityId: insertedId, after: { number, supplier: supplier.name, amount, discount, billNumber: d.billNumber } }, { session });
    return d;
  }));
  return { payment: doc, duplicate };
}

export async function listSupplierPayments(q) {
  const { supplierPayments, suppliers } = getCollections();
  const everything = q.all === '1'; // used for printing the whole filtered list
  const { page, limit, skip } = everything ? { page: 1, limit: 2000, skip: 0 } : paging(q);
  const filter = {};
  if (q.supplierId) filter.supplierId = toObjectId(q.supplierId, 'supplierId');
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.paidAt = { $gte: start, $lt: end }; }
  if (q.q && String(q.q).trim()) {
    const rx = new RegExp(escapeRegex(String(q.q).trim()), 'i');
    const ids = (await suppliers.find({ name: rx }, { projection: { _id: 1 } }).toArray()).map((s) => s._id);
    filter.$or = [{ paymentNumber: rx }, { billNumber: rx }, { reference: rx }, { supplierName: rx }, ...(ids.length ? [{ supplierId: { $in: ids } }] : [])];
  }
  const [items, total, sums] = await Promise.all([
    supplierPayments.find(filter).sort({ paidAt: -1 }).skip(skip).limit(limit).toArray(),
    supplierPayments.countDocuments(filter),
    supplierPayments.aggregate([{ $match: filter }, { $group: { _id: null, amount: { $sum: '$amount' }, discount: { $sum: { $ifNull: ['$discount', 0] } } } }]).toArray(),
  ]);
  const sup = new Map((await suppliers.find({ _id: { $in: [...new Set(items.map((i) => String(i.supplierId)))].map((x) => toObjectId(x)) } }, { projection: { name: 1 } }).toArray()).map((s) => [String(s._id), s.name]));
  const by = await names(items.map((i) => i.paidBy));
  return {
    items: items.map((p) => ({ ...p, supplierName: p.supplierName || sup.get(String(p.supplierId)) || '', createdByName: by.get(String(p.paidBy)) || '' })),
    total, page, pages: Math.ceil(total / limit), paidTotal: round2(sums[0]?.amount || 0), discountTotal: round2(sums[0]?.discount || 0),
  };
}

/** One payment with everything a printed voucher needs */
export async function getSupplierPayment(id) {
  const { supplierPayments, suppliers, accounts } = getCollections();
  const p = await supplierPayments.findOne({ _id: id });
  if (!p) throw new AppError(404, 'Payment not found');
  const [supplier, acc, by] = await Promise.all([
    suppliers.findOne({ _id: p.supplierId }, { projection: { name: 1, phone: 1, address: 1 } }),
    p.accountId ? accounts.findOne({ _id: p.accountId }, { projection: { name: 1 } }) : null,
    names([p.paidBy]),
  ]);
  return { ...p, supplierName: p.supplierName || supplier?.name || '', supplier, accountName: acc?.name || '', createdByName: by.get(String(p.paidBy)) || '' };
}

/** A supplier's page: totals, the bills behind them, and every payment (newest first, each with its own date and time) */
export async function getSupplierDetail(id) {
  const { purchases, supplierPayments } = getCollections();
  const [supplier] = await supplierBalances({ supplierId: id });
  if (!supplier) throw new AppError(404, 'Supplier not found');
  const [bills, pays] = await Promise.all([
    purchases.find({ supplierId: id, status: { $ne: 'cancelled' } }, { projection: { purchaseNumber: 1, createdAt: 1, status: 1, totalCost: 1 } }).sort({ createdAt: -1 }).limit(200).toArray(),
    supplierPayments.find({ supplierId: id }).sort({ paidAt: -1 }).limit(300).toArray(),
  ]);
  const by = await names(pays.map((p) => p.paidBy));
  return { supplier, bills, payments: pays.map((p) => ({ ...p, createdByName: by.get(String(p.paidBy)) || '' })) };
}
