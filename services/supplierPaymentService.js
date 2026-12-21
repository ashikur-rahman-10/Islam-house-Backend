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

/**
 * The vendor's bills as the payment page needs them: every manual bill with what is paid / waived / still due,
 * the opening balance as a bill of its own, and whatever is left over (purchases, production work, advances) as "general".
 */
export async function vendorLedger(supplierId, { session } = {}) {
  const { supplierBills, supplierPayments } = getCollections();
  const [[supplier], bills, pays] = await Promise.all([
    supplierBalances({ supplierId }),
    supplierBills.find({ supplierId }, { session }).sort({ billDate: 1, createdAt: 1 }).toArray(),
    supplierPayments.aggregate([{ $match: { supplierId } }, { $group: { _id: { billId: '$billId', kind: '$billKind' }, paid: { $sum: '$amount' }, discount: { $sum: { $ifNull: ['$discount', 0] } } } }], { session }).toArray(),
  ]);
  if (!supplier) throw new AppError(404, 'Supplier not found');
  const byBill = new Map(pays.filter((x) => x._id.billId).map((x) => [String(x._id.billId), x]));
  const op = pays.filter((x) => x._id.kind === 'opening').reduce((t, x) => ({ paid: t.paid + x.paid, discount: t.discount + x.discount }), { paid: 0, discount: 0 });
  const rows = bills.map((bl) => {
    const x = byBill.get(String(bl._id));
    const paid = round2(x?.paid || 0), discount = round2(x?.discount || 0), due = round2(bl.amount - paid - discount);
    return { ...bl, paid, discount, due, status: due <= 0 ? 'paid' : paid + discount > 0 ? 'partial' : 'unpaid' };
  });
  const opening = { amount: round2(supplier.openingBalance || 0), paid: round2(op.paid), discount: round2(op.discount) };
  opening.due = round2(opening.amount - opening.paid - opening.discount);
  const openDue = rows.reduce((t, r) => t + Math.max(0, r.due), 0) + Math.max(0, opening.due);
  return { supplier, bills: rows, opening, general: { due: Math.max(0, round2(supplier.outstanding - openDue)) }, outstanding: supplier.outstanding };
}

export async function addSupplierPayment({ user, body }) {
  const { supplierPayments, suppliers, supplierBills } = getCollections();
  const amount = round2(body.amount || 0);
  const discount = round2(body.discount || 0);

  // a new bill with nothing paid yet: just record the bill (it can be paid any time later)
  if (body.newBill && !(amount > 0) && !(discount > 0)) {
    const supplier = await suppliers.findOne({ _id: body.supplierId });
    if (!supplier) throw new AppError(404, 'Supplier not found');
    if (!(body.newBill.amount > 0)) throw new AppError(400, 'Enter the bill amount');
    const bill = await createBill({ supplier, newBill: body.newBill, user, note: body.note });
    return { payment: null, bill, duplicate: false };
  }

  const key = scopedKey(user, body.requestId);
  const { doc, duplicate } = await withIdempotency(supplierPayments, key, () => runInTransaction(async (session) => {
    const supplier = await suppliers.findOne({ _id: body.supplierId }, { session });
    if (!supplier) throw new AppError(404, 'Supplier not found');
    if (!(amount > 0) && !(discount > 0)) throw new AppError(400, 'Enter the amount paid or a discount');
    const method = body.method || 'cash';
    if (amount > 0 && method !== 'cash' && !String(body.reference || '').trim()) throw new AppError(400, 'A transaction reference is required for non-cash payments');

    // what is this payment for?
    let bill = null; let billKind = 'general'; let billNumber = body.billNumber || ''; let billDate = body.billDate || null; let billAmount = null; let billDueBefore = null;
    if (body.newBill) {
      if (!(body.newBill.amount > 0)) throw new AppError(400, 'Enter the bill amount');
      bill = await createBill({ supplier, newBill: body.newBill, user, session });
      billKind = 'bill'; billDueBefore = bill.amount;
    } else if (body.billId) {
      const led = await vendorLedger(supplier._id, { session });
      bill = led.bills.find((x) => String(x._id) === String(body.billId));
      if (!bill) throw new AppError(404, 'Bill not found for this supplier');
      billKind = 'bill'; billDueBefore = bill.due;
    } else if (body.target === 'opening') {
      const led = await vendorLedger(supplier._id, { session });
      billKind = 'opening'; billNumber = 'Opening balance'; billAmount = led.opening.amount; billDueBefore = led.opening.due;
    }
    if (bill) { billNumber = bill.billNumber; billDate = bill.billDate; billAmount = bill.amount; }
    if (billKind !== 'general' && round2(amount + discount) > billDueBefore) {
      throw new AppError(400, `This is more than what is due on ${billNumber} (${billDueBefore}). Pay at most ${billDueBefore}, or choose another bill.`);
    }

    const [bal] = await supplierBalances({ supplierId: supplier._id });
    const dueBefore = round2(bal.outstanding + (body.newBill ? bill.amount : 0)); // a bill made a moment ago is not in the stored balance yet
    const account = amount > 0 ? await resolveAccount(method, body.accountId, { session }) : null;
    const { number } = await nextNumber('supplier-payment', VENDOR_PAYMENT_PREFIX, { session });
    const now = new Date();
    const d = {
      paymentNumber: number, supplierId: supplier._id, supplierName: supplier.name,
      billId: bill?._id ?? null, billKind, billNumber, billDate, billAmount, billDueBefore, billDueAfter: billDueBefore == null ? null : settle(billDueBefore, amount, discount),
      purchaseId: null, jobId: null, lineId: null,
      amount, discount, method: amount > 0 ? method : 'discount', accountId: account?._id ?? null, reference: body.reference || '', note: body.note || '',
      dueBefore, dueAfter: settle(dueBefore, amount, discount),
      paidBy: user._id, paidAt: now, createdAt: now, ...(key && { idempotencyKey: key }), // paidAt = the day it is saved
    };
    const { insertedId } = await supplierPayments.insertOne(d, { session });
    d._id = insertedId;
    if (amount > 0) await recordMoney({ accountId: account._id, direction: 'out', amount, transactionType: 'supplier_payment', referenceType: 'supplierPayment', referenceId: insertedId, userId: user._id, session });
    await logAudit({ actorId: user._id, action: 'supplier_payment.added', entityType: 'supplier_payment', entityId: insertedId, after: { number, supplier: supplier.name, amount, discount, bill: billNumber } }, { session });
    return d;
  }));
  return { payment: doc, bill: null, duplicate };
}

/** A vendor bill entered by hand (the vendor's own memo number + amount). Each bill number is used once per vendor. */
async function createBill({ supplier, newBill, user, note, session }) {
  const { supplierBills } = getCollections();
  const billNumber = String(newBill.billNumber).trim();
  const now = new Date();
  const doc = { supplierId: supplier._id, billNumber, billKey: billNumber.toLowerCase(), billDate: newBill.billDate || now, amount: round2(newBill.amount), note: note || '', createdAt: now, createdBy: user._id };
  try {
    const { insertedId } = await supplierBills.insertOne(doc, { session });
    doc._id = insertedId;
  } catch (e) {
    if (e.code === 11000) throw new AppError(409, `Bill ${billNumber} is already saved for ${supplier.name}. Choose it from the list to pay it.`);
    throw e;
  }
  await logAudit({ actorId: user._id, action: 'supplier_bill.added', entityType: 'supplier_bill', entityId: doc._id, after: { supplier: supplier.name, billNumber, amount: doc.amount } }, { session });
  return doc;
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
  // every payment made for the same bill (like the payment records on an invoice)
  const sameBill = p.billId ? { billId: p.billId }
    : p.billKind === 'opening' ? { billKind: 'opening' }
    : p.billNumber ? { billNumber: p.billNumber, billId: null } : { _id: p.id ?? p._id };
  const records = await supplierPayments.find({ supplierId: p.supplierId, ...sameBill }).sort({ paidAt: 1 }).toArray();
  const accIds = [...new Set(records.map((r) => r.accountId).filter(Boolean).map(String))];
  const accRows = accIds.length ? await accounts.find({ _id: { $in: accIds.map((x) => toObjectId(x)) } }, { projection: { name: 1 } }).toArray() : [];
  const accName = new Map(accRows.map((a) => [String(a._id), a.name]));
  const billRecords = records.map((r) => ({ _id: r._id, paymentNumber: r.paymentNumber, amount: r.amount, discount: r.discount || 0, method: r.method, accountName: accName.get(String(r.accountId)) || '', paidAt: r.paidAt }));
  const billPaid = round2(records.reduce((t, r) => t + r.amount, 0));
  const billDiscount = round2(records.reduce((t, r) => t + (r.discount || 0), 0));
  return {
    ...p, supplierName: p.supplierName || supplier?.name || '', supplier, accountName: acc?.name || '', createdByName: by.get(String(p.paidBy)) || '',
    billRecords, billPaid, billDiscount, billDueNow: p.billAmount == null ? null : round2(p.billAmount - billPaid - billDiscount),
  };
}

/** A supplier's page: totals, the bills behind them, and every payment (newest first, each with its own date and time) */
export async function getSupplierDetail(id) {
  const { purchases, supplierPayments } = getCollections();
  const ledger = await vendorLedger(id);
  const supplier = ledger.supplier;
  const [bills, pays] = await Promise.all([
    purchases.find({ supplierId: id, status: { $ne: 'cancelled' } }, { projection: { purchaseNumber: 1, createdAt: 1, status: 1, totalCost: 1 } }).sort({ createdAt: -1 }).limit(200).toArray(),
    supplierPayments.find({ supplierId: id }).sort({ paidAt: -1 }).limit(300).toArray(),
  ]);
  const by = await names(pays.map((p) => p.paidBy));
  return { supplier, bills, vendorBills: ledger.bills, opening: ledger.opening, generalDue: ledger.general.due, payments: pays.map((p) => ({ ...p, createdByName: by.get(String(p.paidBy)) || '' })) };
}

/**
 * Vendor statement: every bill (debit) and payment / discount (credit) in date order with a running balance.
 * With a date range, everything before it is shown as "Balance brought forward".
 */
export async function getSupplierStatement(id, q = {}) {
  const { suppliers, supplierBills, purchases, productionJobs, supplierPayments } = getCollections();
  const supplier = await suppliers.findOne({ _id: id });
  if (!supplier) throw new AppError(404, 'Supplier not found');
  const [bills, bought, jobs, pays] = await Promise.all([
    supplierBills.find({ supplierId: id }).toArray(),
    purchases.find({ supplierId: id, status: 'received' }, { projection: { purchaseNumber: 1, totalCost: 1, receivedAt: 1, createdAt: 1 } }).toArray(),
    productionJobs.find({ status: { $ne: 'cancelled' }, 'lines.vendorId': id }, { projection: { jobNumber: 1, lines: 1, createdAt: 1 } }).toArray(),
    supplierPayments.find({ supplierId: id }).toArray(),
  ]);
  const all = [];
  if ((supplier.openingBalance || 0) > 0) all.push({ at: supplier.createdAt || new Date(0), order: 0, text: 'Opening balance', bill: round2(supplier.openingBalance) });
  for (const b of bills) all.push({ at: b.billDate || b.createdAt, order: 1, text: `Bill ${b.billNumber}`, bill: b.amount });
  for (const p of bought) all.push({ at: p.receivedAt || p.createdAt, order: 1, text: `Purchase ${p.purchaseNumber}`, bill: p.totalCost });
  for (const j of jobs) for (const l of j.lines) if (String(l.vendorId) === String(id)) all.push({ at: l.createdAt || j.createdAt, order: 1, text: `Production work ${j.jobNumber}${l.category ? ` · ${l.category}` : ''}`, bill: l.amount });
  for (const p of pays) all.push({ at: p.paidAt, order: 2, text: `Payment ${p.paymentNumber}${p.billNumber ? ` · bill ${p.billNumber}` : ''}`, paid: p.amount, discount: p.discount || 0, paymentId: p._id, method: p.method });
  all.sort((a, b) => new Date(a.at) - new Date(b.at) || a.order - b.order);

  let start = null; let end = null;
  if (q.from && q.to) ({ start, end } = dhakaRange(q.from, q.to));
  let balance = 0;
  const rows = [];
  let forward = 0;
  const totals = { bill: 0, paid: 0, discount: 0 };
  for (const e of all) {
    const delta = (e.bill || 0) - (e.paid || 0) - (e.discount || 0);
    const t = new Date(e.at);
    if (start && t < start) { forward = round2(forward + delta); balance = forward; continue; }
    if (end && t >= end) continue;
    balance = round2(balance + delta);
    totals.bill += e.bill || 0; totals.paid += e.paid || 0; totals.discount += e.discount || 0;
    rows.push({ at: e.at, text: e.text, bill: e.bill ?? null, paid: e.paid ?? null, discount: e.discount ?? null, balance, paymentId: e.paymentId || null });
  }
  const [now] = await supplierBalances({ supplierId: id });
  return {
    supplier: { _id: supplier._id, name: supplier.name, phone: supplier.phone || '', address: supplier.address || '' },
    from: q.from || null, to: q.to || null, broughtForward: forward, rows,
    totals: { bill: round2(totals.bill), paid: round2(totals.paid), discount: round2(totals.discount) },
    closing: rows.length ? rows[rows.length - 1].balance : forward, dueNow: now?.outstanding ?? 0,
  };
}
