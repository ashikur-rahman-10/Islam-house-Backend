import { dhakaRange } from '../utils/dateRange.js';
import { getCollections, runInTransaction } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, paging } from '../utils/helpers.js';
import { normalizePhone, searchDigits } from '../utils/phone.js';
import { logAudit } from './auditService.js';

export const primaryAddress = (c) => {
  const a = c?.addresses?.find((x) => x.isDefault) || c?.addresses?.[0];
  return a ? [a.address, a.area].filter(Boolean).join(', ') : '';
};

/**
 * Always creates a NEW customer. Several customers may share one mobile number
 * (family members, shops...), so a phone number is never used to merge or replace records.
 */
export async function createCustomer({ name, phone, email = '', address = '', notes = '' }, { session } = {}) {
  const doc = {
    userId: null, name, phone, phoneNormalized: normalizePhone(phone), email, notes,
    addresses: address ? [{ label: 'Home', address, area: '', isDefault: true }] : [],
    status: 'active', createdAt: new Date(),
  };
  const { insertedId } = await getCollections().customers.insertOne(doc, { session });
  return { ...doc, _id: insertedId, primaryAddress: primaryAddress(doc) };
}

/** Search by full/partial mobile number (any format) or by name. Returns every match, paginated. */
export async function searchCustomers(q) {
  const { customers } = getCollections();
  const { page, limit, skip } = paging(q, 10);
  const filter = { status: { $ne: 'disabled' } };
  const term = String(q.q || '').trim();
  if (term) {
    const digits = searchDigits(term);
    const or = [{ name: new RegExp(escapeRegex(term), 'i') }];
    if (digits.length >= 3) or.push({ phoneNormalized: new RegExp(escapeRegex(digits)) });
    filter.$or = or;
  }
  const [items, total] = await Promise.all([
    customers.find(filter).sort({ name: 1, _id: 1 }).skip(skip).limit(limit).toArray(),
    customers.countDocuments(filter),
  ]);
  return { items: items.map((c) => ({ ...c, primaryAddress: primaryAddress(c) })), total, page, pages: Math.ceil(total / limit) };
}

/** The address text copied onto an invoice so later customer edits never change history */
export function addressSnapshot(customer, addressIndex) {
  if (!customer) return '';
  const a = Number.isInteger(addressIndex) ? customer.addresses?.[addressIndex] : customer.addresses?.find((x) => x.isDefault) || customer.addresses?.[0];
  return a ? [a.address, a.area].filter(Boolean).join(', ') : '';
}

/** Walk-in invoice -> registered customer. The only edit ever made to a finalized invoice; guarded and audited. */
export async function assignCustomerToInvoice({ invoiceId, customerId, addressIndex, reason, user }) {
  const { sales, customers, payments } = getCollections();
  return runInTransaction(async (session) => {
    const customer = await customers.findOne({ _id: customerId }, { session });
    if (!customer) throw new AppError(404, 'Customer not found');
    const snapshot = { name: customer.name, phone: customer.phone, address: addressSnapshot(customer, addressIndex) };
    const sale = await sales.findOneAndUpdate(
      { _id: invoiceId, customerId: null },
      { $set: { customerId, customerType: 'registered', customerSnapshot: snapshot, customerAssignedAt: new Date(), customerAssignedBy: user._id } },
      { session, returnDocument: 'after' },
    );
    if (!sale) throw new AppError(409, 'Invoice not found or already has a customer');
    await payments.updateMany({ invoiceId }, { $set: { customerId } }, { session });
    await logAudit({ actorId: user._id, action: 'invoice.customer_assigned', entityType: 'invoice', entityId: invoiceId, before: { customerId: null }, after: { customerId, snapshot }, reason }, { session });
    return sale;
  });
}

/** Customer ledger: every invoice and payment, and what is still owed */
export async function ledger(customerId, user) {
  const { customers, sales, payments } = getCollections();
  const customer = await customers.findOne({ _id: customerId });
  if (!customer) throw new AppError(404, 'Customer not found');
  const own = hasPermission(user, P.SALES_VIEW_ALL) || hasPermission(user, P.PAYMENTS_VIEW) ? {} : { salesExecutiveId: user._id };
  const invoices = await sales.find({ customerId, ...own }, { projection: { items: 0 } }).sort({ finalizedAt: -1 }).toArray();
  const ids = invoices.map((i) => i._id);
  const pays = await payments.find({ invoiceId: { $in: ids } }).sort({ receivedAt: -1 }).toArray();
  const sum = (k) => Math.round(invoices.reduce((s, i) => s + (i[k] || 0), 0) * 100) / 100;
  return {
    customer,
    invoices,
    payments: pays.map(({ idempotencyKey, ...p }) => p),
    totals: { billed: sum('grandTotal'), returned: sum('returnedAmount'), paid: sum('paidAmount'), refunded: sum('refundedAmount'), due: sum('dueAmount') },
  };
}

/** Customers who still owe money, biggest due first (no search needed; optional q narrows by name / mobile number) */
export async function customersWithDue(q, user) {
  const { sales } = getCollections();
  const { page, limit, skip } = paging(q, 20);
  // staff who may only see their own sales see only their own customers' dues
  const own = hasPermission(user, P.SALES_VIEW_ALL) || hasPermission(user, P.PAYMENTS_VIEW) ? {} : { salesExecutiveId: user._id };
  // optional date filter on the invoice date (old opening dues use their opening date)
  let dateMatch = {};
  if (q.from && q.to) {
    const { start, end } = dhakaRange(q.from, q.to);
    const r = { $gte: start, $lt: end };
    dateMatch = { $or: [{ finalizedAt: r }, { finalizedAt: null, openingDate: r }] };
  }
  const term = String(q.q || '').trim();
  const digits = searchDigits(term);
  const or = [{ 'c.name': new RegExp(escapeRegex(term), 'i') }];
  if (digits.length >= 3) or.push({ 'c.phoneNormalized': new RegExp(escapeRegex(digits)) });

  const [r] = await sales.aggregate([
    { $match: { dueAmount: { $gt: 0 }, customerId: { $ne: null }, ...own, ...dateMatch } },
    { $group: { _id: '$customerId', invoices: { $sum: 1 }, due: { $sum: '$dueAmount' }, oldest: { $min: { $ifNull: ['$finalizedAt', '$openingDate'] } } } },
    { $lookup: { from: 'customers', localField: '_id', foreignField: '_id', as: 'c' } },
    { $unwind: '$c' },
    ...(term ? [{ $match: { $or: or } }] : []),
    { $sort: { due: -1, _id: 1 } },
    { $facet: {
      items: [{ $skip: skip }, { $limit: limit }, { $project: { name: '$c.name', phone: '$c.phone', addresses: '$c.addresses', invoices: 1, due: 1, oldest: 1 } }],
      totals: [{ $group: { _id: null, customers: { $sum: 1 }, totalDue: { $sum: '$due' } } }],
    } },
  ]).toArray();
  const t = r.totals[0] || { customers: 0, totalDue: 0 };
  return {
    items: r.items.map(({ addresses, due, ...x }) => ({ ...x, due: Math.round(due * 100) / 100, primaryAddress: primaryAddress({ addresses }) })),
    total: t.customers, totalDue: Math.round(t.totalDue * 100) / 100, page, pages: Math.ceil(t.customers / limit),
  };
}
