import { STAFF_ROLES } from '../config/permissions.js';
import { assertNotBelowCost } from './priceFloor.js';
import { getCollections, runInTransaction } from '../config/db.js';
import { pickPaymentAccount } from './paymentAccounts.js';
import { P, hasPermission } from '../config/permissions.js';
import { dhakaRange } from '../utils/dateRange.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { paging, scopedKey } from '../utils/helpers.js';
import { computeSaleTotals } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { releaseAllocations, reserveLine } from './batchService.js';
import { effectivePrice } from './bookService.js';
import { finalizeSale } from './salesService.js';
import { recordPayment } from './paymentService.js';
import { getSettings } from './settingsService.js';
import { logAudit } from './auditService.js';

// Stock policy: reserved when the order is placed, released on cancel, and removed from
// on-hand stock (with the invoice) when the order is shipped.
const TRANSITIONS = {
  placed: ['confirmed', 'cancelled'],
  confirmed: ['processing', 'cancelled'],
  processing: ['shipped', 'cancelled'],
  shipped: ['delivered'],
  delivered: [], cancelled: [],
};

const shippingFor = (settings, area = '') =>
  /dhaka|ঢাকা/i.test(area) ? settings.shipping.insideDhaka : settings.shipping.outsideDhaka;

export async function createOrder({ user, body }) {
  if (STAFF_ROLES.includes(user.role)) throw new AppError(403, 'Staff accounts cannot order from the website. Use the POS.');
  const { customers, orders, books } = getCollections();
  const customer = await customers.findOne({ userId: user._id });
  if (!customer) throw new AppError(403, 'A customer account is required to place an order');
  const key = scopedKey(user, body.requestId);

  const { doc, duplicate } = await withIdempotency(orders, key, () => runInTransaction(async (session) => {
    const settings = await getSettings({ session });
    if (!settings.paymentMethods[body.paymentMethod]) throw new AppError(400, 'This payment method is not available');
    const paymentAccount = body.paymentMethod === 'cod' ? null : pickPaymentAccount(settings, body.paymentMethod, body.paymentAccountId);

    const docs = await books.find({ _id: { $in: body.items.map((i) => i.bookId) }, isPublished: true, status: { $nin: ['inactive', 'archived'] } }, { session }).toArray();
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const lines = body.items.map((i) => {
      const b = byId.get(String(i.bookId));
      if (!b) throw new AppError(400, 'An item in your cart is no longer available');
      return { bookId: b._id, quantity: i.quantity, unitPrice: effectivePrice(b), unitCost: 0, titleSnapshot: b.title, skuSnapshot: b.sku };
    });
    const ids = lines.map((l) => String(l.bookId));
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'Duplicate books in cart');

    const totals = computeSaleTotals({ lines, shippingFee: shippingFor(settings, body.deliveryAddress.area) });
    const reservations = [];
    for (const l of [...lines].sort((a, b) => String(a.bookId).localeCompare(String(b.bookId)))) {
      reservations.push(...(await reserveLine(byId.get(String(l.bookId)), l.quantity, { session })));
    }

    assertNotBelowCost(totals.items.map((i) => ({
      title: i.titleSnapshot, lineTotal: i.lineTotal,
      cost: reservations.filter((r) => String(r.forBookId ?? r.bookId) === String(i.bookId)).reduce((s, r) => s + r.quantity * (r.unitCost || 0), 0) || (byId.get(String(i.bookId)).purchaseCost || 0) * i.quantity,
    })));

    const { number } = await nextNumber('order', 'ORD', { session });
    const now = new Date();
    const order = {
      orderNumber: number, customerId: customer._id,
      items: totals.items.map((i) => ({
        bookId: i.bookId, titleSnapshot: i.titleSnapshot, skuSnapshot: i.skuSnapshot, quantity: i.quantity,
        unitPrice: i.unitPrice, discountAmount: i.discountAmount, lineTotal: i.lineTotal,
      })),
      subtotal: totals.subtotal, discountTotal: totals.discountTotal, shippingFee: totals.shippingFee, grandTotal: totals.grandTotal,
      paymentMethod: body.paymentMethod, paymentAccount, paymentStatus: 'unpaid', paidAmount: 0,
      reservations, // exact batches reserved: released on cancel, consumed on shipment
      orderStatus: 'placed', statusHistory: [{ status: 'placed', at: now, by: user._id }],
      deliveryAddress: body.deliveryAddress, note: body.note || '', invoiceId: null, invoiceNumber: null,
      createdAt: now, updatedAt: now, ...(key && { idempotencyKey: key }),
    };
    const { insertedId } = await orders.insertOne(order, { session });
    order._id = insertedId;

    if (body.paymentMethod !== 'cod' && body.paymentReference) {
      await recordPayment({
        order, customerId: customer._id, method: body.paymentMethod, amount: body.paymentAmount ?? order.grandTotal,
        transactionReference: body.paymentReference, user, canVerify: false, session,
      });
    }
    return order;
  }));
  return { order: doc, duplicate };
}

/** Customer reports a manual (bank/mobile) payment for an order; staff must verify it */
export async function submitOrderPayment({ user, orderId, body }) {
  const { orders, customers } = getCollections();
  const customer = await customers.findOne({ userId: user._id });
  const order = await orders.findOne({ _id: orderId, customerId: customer?._id });
  if (!order) throw new AppError(404, 'Order not found');
  if (['cancelled', 'delivered'].includes(order.orderStatus)) throw new AppError(409, 'This order can no longer take payments');
  return runInTransaction((session) => recordPayment({
    order, customerId: customer._id, method: body.method, amount: body.amount,
    transactionReference: body.transactionReference, user, canVerify: false, session,
  }));
}

export async function listMine(user, q) {
  const { orders, customers } = getCollections();
  const customer = await customers.findOne({ userId: user._id });
  if (!customer) return { items: [], total: 0, page: 1, pages: 0 };
  const { page, limit, skip } = paging(q);
  const filter = { customerId: customer._id };
  const [items, total] = await Promise.all([
    orders.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    orders.countDocuments(filter),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

export async function listAll(q) {
  const { orders } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = {};
  if (q.status) filter.orderStatus = q.status;
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.createdAt = { $gte: start, $lt: end }; }
  if (q.q) filter.orderNumber = new RegExp(q.q.trim().replace(/[^\w-]/g, ''), 'i');
  const [items, total] = await Promise.all([
    orders.aggregate([
      { $match: filter }, { $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer', pipeline: [{ $project: { name: 1, phone: 1 } }] } },
      { $addFields: { customer: { $first: '$customer' } } },
    ]).toArray(),
    orders.countDocuments(filter),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

export async function getOne(orderId) {
  const [order] = await getCollections().orders.aggregate([
    { $match: { _id: orderId } },
    { $lookup: { from: 'customers', localField: 'customerId', foreignField: '_id', as: 'customer', pipeline: [{ $project: { name: 1, phone: 1 } }] } },
    { $addFields: { customer: { $first: '$customer' } } },
  ]).toArray();
  if (!order) throw new AppError(404, 'Order not found');
  return order;
}

export async function getMine(user, orderId) {
  const { orders, customers } = getCollections();
  const customer = await customers.findOne({ userId: user._id });
  const order = await orders.findOne({ _id: orderId, customerId: customer?._id });
  if (!order) throw new AppError(404, 'Order not found');
  return order;
}

export async function cancelOrder({ user, orderId, reason, asCustomer }) {
  const { orders, payments, customers } = getCollections();
  return runInTransaction(async (session) => {
    const own = asCustomer ? { customerId: (await customers.findOne({ userId: user._id }, { session }))?._id } : {};
    const order = await orders.findOne({ _id: orderId, ...own }, { session });
    if (!order) throw new AppError(404, 'Order not found');
    const allowed = asCustomer ? ['placed', 'confirmed'] : ['placed', 'confirmed', 'processing'];
    if (!allowed.includes(order.orderStatus)) throw new AppError(409, `An order that is "${order.orderStatus}" cannot be cancelled`);

    const verified = await payments.countDocuments({ orderId, paymentType: 'collection', verificationStatus: 'verified', isReversed: { $ne: true } }, { session });
    if (verified) throw new AppError(409, 'This order has a verified payment. Reverse the payment first, then cancel.');

    const upd = await orders.findOneAndUpdate(
      { _id: orderId, orderStatus: order.orderStatus },
      { $set: { orderStatus: 'cancelled', cancelReason: reason || '', cancelledAt: new Date(), updatedAt: new Date() }, $push: { statusHistory: { status: 'cancelled', at: new Date(), by: user._id } } },
      { session },
    );
    if (!upd) throw new AppError(409, 'Order status changed, please retry');
    await releaseAllocations(order.reservations || [], { session });
    await payments.updateMany({ orderId, verificationStatus: 'pending' }, { $set: { verificationStatus: 'rejected', rejectReason: 'order cancelled' } }, { session });
    await logAudit({ actorId: user._id, action: 'order.cancelled', entityType: 'order', entityId: orderId, before: { orderStatus: order.orderStatus }, after: { orderStatus: 'cancelled' }, reason }, { session });
    return { ok: true };
  });
}

export async function updateStatus({ user, orderId, status, collect }) {
  const { orders, customers, sales } = getCollections();
  if (status === 'cancelled') return cancelOrder({ user, orderId, reason: 'Cancelled by staff', asCustomer: false });

  return runInTransaction(async (session) => {
    const order = await orders.findOne({ _id: orderId }, { session });
    if (!order) throw new AppError(404, 'Order not found');
    if (!TRANSITIONS[order.orderStatus]?.includes(status)) {
      throw new AppError(409, `Cannot move an order from "${order.orderStatus}" to "${status}"`);
    }
    const set = { orderStatus: status, updatedAt: new Date() };
    const upd = await orders.findOneAndUpdate(
      { _id: orderId, orderStatus: order.orderStatus },
      { $set: set, $push: { statusHistory: { status, at: new Date(), by: user._id } } },
      { session },
    );
    if (!upd) throw new AppError(409, 'Order status changed, please retry');

    if (status === 'shipped') {
      const lines = order.items.map((i) => ({
        bookId: i.bookId, quantity: i.quantity, unitPrice: i.unitPrice, discountAmount: i.discountAmount,
        titleSnapshot: i.titleSnapshot, skuSnapshot: i.skuSnapshot,
      }));
      const da = order.deliveryAddress || {};
      const customer = await customers.findOne({ _id: order.customerId }, { session });
      const { sale } = await finalizeSale({
        session, channel: 'online', order, customer, lines, shippingFee: order.shippingFee,
        addressText: [da.address, da.area].filter(Boolean).join(', '),
        user, reservedAllocations: order.reservations || [], canVerify: true,
      });
      await orders.updateOne({ _id: orderId }, { $set: { invoiceId: sale._id, invoiceNumber: sale.invoiceNumber } }, { session });
    }

    if (status === 'delivered' && collect) {
      if (!hasPermission(user, P.PAYMENTS_COLLECT)) throw new AppError(403, 'You cannot collect payments');
      const sale = await sales.findOne({ _id: order.invoiceId }, { session });
      if (sale?.dueAmount > 0) {
        await recordPayment({
          invoice: sale, order, method: collect.method || 'cash', amount: collect.amount ?? sale.dueAmount,
          transactionReference: collect.transactionReference, accountId: collect.accountId, user, canVerify: true, session,
        });
      }
    }
    return orders.findOne({ _id: orderId }, { session });
  });
}

export async function countNew() {
  return getCollections().orders.countDocuments({ orderStatus: 'placed' });
}
