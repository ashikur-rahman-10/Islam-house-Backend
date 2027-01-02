import { getCollections, runInTransaction } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { scopedKey } from '../utils/helpers.js';
import { computeSaleTotals, paymentStatusOf, round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { applyAllocations, consumeReserved, planForLine } from './batchService.js';
import { averageCost, costOfAllocations } from './batchMath.js';
import { priceFor } from './pricing.js';
import { assertNotBelowCost } from './priceFloor.js';
import { featureEnabled } from './featureService.js';
import { recordPayment } from './paymentService.js';
import { issueToken } from './invoiceService.js';
import { getSettings } from './settingsService.js';
import { addressSnapshot } from './customerService.js';
import { employeeSnapshot } from '../config/employeeAuth.js';
import { isCombo } from '../config/combo.js';
import { resolveDiscounts } from './discountPolicy.js';
import { logAudit } from './auditService.js';
import { offlineCustomer, readPriceProof, saleTime } from './offlineService.js';
import { P, hasPermission } from '../config/permissions.js';

/**
 * The single place where a sale becomes final. Used by POS and by online-order dispatch,
 * so both channels follow identical stock / payment / numbering rules.
 * Must run inside a transaction: stock, invoice number, sale and payments commit together
 * or not at all.
 */
export async function finalizeSale({
  session, channel, order = null, customer = null, lines, orderDiscount = 0, shippingFee = 0,
  payments = [], user, salesExecutiveId, reservedAllocations = null, addressText = '', canVerify, idempotencyKey, offline = null,
}) {
  const { sales, payments: paymentsCol, orders, books: booksCol } = getCollections();
  const settings = await getSettings({ session });

  const ids = lines.map((l) => String(l.bookId));
  if (new Set(ids).size !== ids.length) throw new AppError(400, 'Each item may appear only once; increase the quantity instead');

  // FIFO cost allocation (or the exact batches an online order reserved) BEFORE totals, so COGS is the real batch cost
  // a combo (package) has no stock of its own: selling one takes the items inside it out of stock
  const docs = await booksCol.find({ _id: { $in: lines.map((l) => l.bookId) } }, { session, projection: { isPackage: 1, components: 1, sellingPrice: 1, purchaseCost: 1 } }).toArray();
  const docById = new Map(docs.map((d) => [String(d._id), d]));
  const innerIds = docs.filter(isCombo).flatMap((d) => d.components.map((c) => c.bookId));
  const innerTitle = new Map((innerIds.length ? await booksCol.find({ _id: { $in: innerIds } }, { session, projection: { title: 1 } }).toArray() : []).map((d) => [String(d._id), d.title]));
  const allocByBook = new Map();
  for (const l of [...lines].sort((a, b) => String(a.bookId).localeCompare(String(b.bookId)))) {
    const doc = docById.get(String(l.bookId));
    let allocs;
    if (reservedAllocations) {
      allocs = reservedAllocations.filter((a) => String(a.forBookId ?? a.bookId) === String(l.bookId));
      const expected = isCombo(doc) ? doc.components.reduce((s, c) => s + c.quantity * l.quantity, 0) : l.quantity;
      if (allocs.reduce((q, a) => q + a.quantity, 0) !== expected) throw new AppError(409, 'Reserved stock does not match the order');
    } else {
      allocs = (await planForLine(doc || { _id: l.bookId }, l.quantity, { session })).allocations;
    }
    allocByBook.set(String(l.bookId), allocs);
  }
  const costed = lines.map((l) => ({ ...l, costTotal: costOfAllocations(allocByBook.get(String(l.bookId))) }));
  const totals = computeSaleTotals({ lines: costed, orderDiscount, shippingFee });
  // an offline bill must become exactly the invoice that was printed: never a different amount without anyone seeing it
  if (offline && Math.round(offline.total * 100) !== Math.round(totals.grandTotal * 100)) {
    throw new AppError(409, `The price has changed since this bill was printed (printed ${offline.total}, now ${totals.grandTotal})`);
  }
  let belowCostReason = '';
  try {
    assertNotBelowCost(totals.items.map((i) => ({ title: i.titleSnapshot, lineTotal: i.lineTotal, cost: i.costTotal || (docById.get(String(i.bookId))?.purchaseCost || 0) * i.quantity })), orderDiscount);
  } catch (e) {
    if (!offline) throw e;
    belowCostReason = e.message; // the money was already taken at the counter: record the sale and flag it for the admin
  }

  // existing verified/pending payments already taken against the online order
  const orderPays = order ? await paymentsCol.find({ orderId: order._id, invoiceId: null, paymentType: 'collection' }, { session }).toArray() : [];
  const alreadyPaid = round2(orderPays.filter((p) => p.verificationStatus === 'verified').reduce((s, p) => s + p.amount, 0));
  const nowPaying = round2(payments.reduce((s, p) => s + p.amount, 0));
  if (alreadyPaid + nowPaying > totals.grandTotal) throw new AppError(400, 'Payments exceed the invoice total');
  if (alreadyPaid + nowPaying < totals.grandTotal && !customer) {
    throw new AppError(400, 'Choose a registered customer for a due sale (walk-in sales must be paid in full)');
  }

  const { number, sequence } = await nextNumber('invoice', settings.invoice.prefix, { session });
  const now = offline?.soldAt ?? new Date();
  const sale = {
    invoiceNumber: number, invoiceSequence: sequence, orderId: order?._id ?? null,
    customerId: customer?._id ?? null,
    customerType: customer ? 'registered' : 'walk_in',
    customerSnapshot: customer ? { name: customer.name, phone: customer.phone, address: addressText } : null,
    saleChannel: channel, status: 'finalized',
    items: totals.items.map((i) => ({
      bookId: i.bookId, titleSnapshot: i.titleSnapshot, skuSnapshot: i.skuSnapshot, quantity: i.quantity,
      unitPrice: i.unitPrice, discountAmount: i.discountAmount, billShare: i.billShare, mrpSnapshot: i.mrpSnapshot ?? docById.get(String(i.bookId))?.sellingPrice ?? i.unitPrice,
      unitCostSnapshot: isCombo(docById.get(String(i.bookId))) ? round2(i.costTotal / i.quantity) : averageCost(allocByBook.get(String(i.bookId))), lineTotal: i.lineTotal, costTotal: i.costTotal,
      // for a combo each allocation also says WHICH item it came from, and the sale line remembers what was inside it
      batchAllocations: allocByBook.get(String(i.bookId)).map(({ batchId, quantity, unitCost, bookId }) => ({ batchId, quantity, unitCost, ...(isCombo(docById.get(String(i.bookId))) && { bookId }) })),
      ...(isCombo(docById.get(String(i.bookId))) && { components: docById.get(String(i.bookId)).components.map((c) => ({ bookId: c.bookId, titleSnapshot: innerTitle.get(String(c.bookId)) || '', quantityPerUnit: c.quantity })) }),
    })),
    subtotal: totals.subtotal, discountTotal: totals.discountTotal, shippingFee: totals.shippingFee,
    taxAmount: 0, grandTotal: totals.grandTotal,
    paidAmount: 0, refundedAmount: 0, returnedAmount: 0, dueAmount: totals.grandTotal, paymentStatus: 'unpaid',
    createdBy: user._id, employeeSnapshot: employeeSnapshot(user), salesExecutiveId: salesExecutiveId ?? user._id, finalizedAt: now, createdAt: now,
    ...(idempotencyKey && { idempotencyKey }),
    ...(offline && { offline: { billNumber: offline.billNumber, soldAt: offline.soldAt, syncedAt: new Date() } }),
  };
  const { insertedId } = await sales.insertOne(sale, { session });
  sale._id = insertedId;

  // stock out: guarded batch updates + aggregate + movements, in this same transaction
  const allAllocs = [...allocByBook.values()].flat();
  if (reservedAllocations) {
    await consumeReserved({ allocations: allAllocs, referenceType: 'sale', referenceId: insertedId, userId: user._id, session });
  } else {
    await applyAllocations({ allocations: allAllocs, type: 'sale', referenceType: 'sale', referenceId: insertedId, userId: user._id, session });
  }

  // attach and count payments already taken on the order
  if (order && orderPays.length) {
    await paymentsCol.updateMany({ _id: { $in: orderPays.map((p) => p._id) } }, { $set: { invoiceId: insertedId } }, { session });
    if (alreadyPaid > 0) {
      const paid = alreadyPaid;
      sale.paidAmount = paid; sale.dueAmount = round2(sale.grandTotal - paid);
      sale.paymentStatus = paymentStatusOf(sale);
      await sales.updateOne({ _id: insertedId }, { $set: { paidAmount: sale.paidAmount, dueAmount: sale.dueAmount, paymentStatus: sale.paymentStatus } }, { session });
    }
  }

  // payments taken now (each: payment record + invoice totals + cash movement)
  let current = (await sales.findOne({ _id: insertedId }, { session }));
  for (const p of payments) {
    await recordPayment({
      invoice: current, order, customerId: customer?._id ?? null, method: p.method, amount: p.amount,
      transactionReference: p.transactionReference, accountId: p.accountId, user, canVerify, session, receivedAt: offline?.soldAt,
    });
    current = await sales.findOne({ _id: insertedId }, { session });
  }

  if (belowCostReason) {
    await logAudit({ actorId: user._id, action: 'sale.below_cost_offline', entityType: 'sale', entityId: insertedId, after: { billNumber: offline.billNumber, warning: belowCostReason } }, { session });
  }

  const token = await issueToken(insertedId, { session });
  return { sale: current, verifyToken: token };
}

/** POS sale: prices come from the database, never from the client */
export async function createPosSale({ user, body }) {
  const { sales, books } = getCollections();
  const key = scopedKey(user, body.requestId);
  const canVerify = hasPermission(user, P.PAYMENTS_COLLECT);

  let token = null;
  const offline = body.offline ? { billNumber: body.offline.billNumber, total: body.offline.total, soldAt: saleTime(body.offline.soldAt) } : null;
  const { doc, duplicate } = await withIdempotency(sales, key, () => runInTransaction(async (session) => {
    const docs = await books.find({ _id: { $in: body.items.map((i) => i.bookId) } }, { session }).toArray();
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const priceList = body.priceList || 'retail';
    if (priceList === 'wholesale') {
      if (!(await featureEnabled('wholesale'))) throw new AppError(403, 'This feature is turned off');
      if (!hasPermission(user, P.PRICING_WHOLESALE)) throw new AppError(403, 'You are not allowed to sell at wholesale prices');
    }
    const posSettings = await getSettings({ session });
    const overrides = [];
    const lines = body.items.map((i) => {
      const b = byId.get(String(i.bookId));
      if (!b) throw new AppError(404, 'An item in the cart no longer exists');
      // an offline bill was already handed over, so a later status change cannot undo it
      if (!offline && ['archived', 'inactive'].includes(b.status)) throw new AppError(409, `"${b.title}" is not available for sale`);
      const signed = offline ? readPriceProof(b._id, i.priceProof, offline.soldAt) : null;
      const priced = signed ? { ...b, sellingPrice: signed.mrp, wholesalePrice: signed.wholesale ?? b.wholesalePrice } : b;
      const listPrice = priceFor(priced, priceList, (x) => x.sellingPrice); // the counter starts from the MRP; discounts are given there
      let unitPrice = listPrice;
      if (i.unitPriceOverride !== undefined && i.unitPriceOverride !== listPrice) {
        if (!posSettings.pos?.allowPriceChange) throw new AppError(403, 'Changing a price at the POS is turned off in Settings');
        if (!hasPermission(user, P.PRICING_OVERRIDE)) throw new AppError(403, 'You are not allowed to change a price');
        unitPrice = i.unitPriceOverride;
        overrides.push({ bookId: b._id, title: b.title, listPrice, price: unitPrice });
      }
      return {
        bookId: b._id, quantity: i.quantity, unitPrice, discountAmount: i.discountAmount || 0, discountPercent: i.discountPercent || 0,
        titleSnapshot: b.title, skuSnapshot: b.sku, mrpSnapshot: priced.sellingPrice,
      };
    });

    // walk-in = no customer record at all; registered customers must be chosen explicitly (never matched by phone)
    let customer = null;
    if (body.customerId) {
      customer = await getCollections().customers.findOne({ _id: body.customerId }, { session });
      if (!customer) throw new AppError(404, 'Customer not found');
    } else if (body.newCustomer) {
      customer = await offlineCustomer(user, body.newCustomer, { session });
    }

    // discounts: the server turns percentages into amounts and enforces permission + limit (the master price is never changed)
    const settings = await getSettings({ session });
    const d = resolveDiscounts({
      lines, orderDiscount: body.orderDiscount, orderDiscountPercent: body.orderDiscountPercent,
      canApply: hasPermission(user, P.DISCOUNTS_APPLY), canApprove: hasPermission(user, P.DISCOUNTS_APPROVE),
      maxPercent: settings.pos?.maxDiscountPercent ?? 10,
    });
    if (!d.ok) throw new AppError(d.status, d.error);

    let executive = user._id;
    if (body.salesExecutiveId) {
      if (!hasPermission(user, P.SALES_VIEW_ALL)) throw new AppError(403, 'You can only record sales under your own name');
      executive = body.salesExecutiveId;
    }

    const r = await finalizeSale({
      session, channel: 'offline', customer, addressText: addressSnapshot(customer, body.addressIndex), lines: d.lines, orderDiscount: d.orderDiscount,
      payments: body.payments || [], user, salesExecutiveId: executive, canVerify, idempotencyKey: key, offline,
    });
    token = r.verifyToken;
    for (const o of overrides) {
      await logAudit({ actorId: user._id, action: 'sale.price_override', entityType: 'sale', entityId: r.sale._id, before: { price: o.listPrice }, after: { price: o.price, item: o.title } }, { session });
    }
    if (priceList === 'wholesale') await sales.updateOne({ _id: r.sale._id }, { $set: { priceList } }, { session });
    if (body.source && body.source !== 'shop') await sales.updateOne({ _id: r.sale._id }, { $set: { source: body.source } }, { session }); // facebook, rokomari, wafilife, phone, other
    if (d.discountTotal > 0) {
      await logAudit({
        actorId: user._id, action: d.needsApproval ? 'sale.discount_approved' : 'sale.discount_given', entityType: 'sale', entityId: r.sale._id,
        after: { discountTotal: d.discountTotal, effectivePercent: d.effectivePercent, limitPercent: settings.pos?.maxDiscountPercent ?? 10 },
      }, { session });
    }
    return r.sale;
  }));
  // the first attempt reached the server but its answer was lost: remember the number that was printed
  if (duplicate && offline && !doc.offline) {
    doc.offline = { billNumber: offline.billNumber, soldAt: offline.soldAt, syncedAt: new Date() };
    await sales.updateOne({ _id: doc._id }, { $set: { offline: doc.offline } });
  }
  return { sale: doc, verifyToken: token, duplicate };
}
