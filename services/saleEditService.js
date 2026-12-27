import { assertNotBelowCost } from './priceFloor.js';
import { getCollections, runInTransaction } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { computeSaleTotals, round2 } from './financeMath.js';
import { applyAllocations, planForLine, restoreAllocations } from './batchService.js';
import { averageCost, costOfAllocations } from './batchMath.js';
import { getSettings } from './settingsService.js';
import { resolveDiscounts } from './discountPolicy.js';
import { logAudit } from './auditService.js';
import { employeeSnapshot } from '../config/employeeAuth.js';
import { isCombo } from '../config/combo.js';
import { priceFor } from './pricing.js';
import { checkInvoiceEdit } from '../config/invoiceEdit.js';
import { P, hasPermission } from '../config/permissions.js';

const brief = (items) => items.map((i) => ({ bookId: i.bookId, title: i.titleSnapshot, quantity: i.quantity, lineTotal: i.lineTotal }));

/** Why an invoice can never be edited, whoever asks (null = fine) */
export async function editBlocker(sale, { session } = {}) {
  if (sale.status !== 'finalized') return 'Only a finished invoice can be edited';
  if (sale.orderId) return 'Invoices made from online orders cannot be edited';
  if (sale.items.some((i) => !i.batchAllocations?.length)) return 'This old invoice has no stock record, so it cannot be edited';
  if (await getCollections().returns.countDocuments({ invoiceId: sale._id, status: 'approved' }, { session })) return 'This invoice has a return, so it cannot be edited';
  return null;
}

/**
 * Edit an invoice IN PLACE (same number). Stock, cost, totals, due and the audit trail all change in one transaction:
 * the old copies go back to their batches, the new lines are taken out by FIFO again. Payments already received stay as they are.
 * Prices of lines that were already on the invoice never change; only quantity, discount, and adding / removing items.
 */
export async function editInvoice({ invoiceId, user, body }) {
  const { sales, books } = getCollections();
  return runInTransaction(async (session) => {
    const sale = await sales.findOne({ _id: invoiceId }, { session });
    if (!sale) throw new AppError(404, 'Invoice not found');
    const gate = checkInvoiceEdit({ user, sale });
    if (!gate.ok) throw new AppError(gate.status, gate.error);
    const blocked = await editBlocker(sale, { session });
    if (blocked) throw new AppError(409, blocked);

    const ids = body.items.map((i) => String(i.bookId));
    if (new Set(ids).size !== ids.length) throw new AppError(400, 'Each item may appear only once; increase the quantity instead');

    const docs = await books.find({ _id: { $in: body.items.map((i) => i.bookId) } }, { session }).toArray();
    const docById = new Map(docs.map((d) => [String(d._id), d]));
    const oldBy = new Map(sale.items.map((i) => [String(i.bookId), i]));
    const priceList = sale.priceList || 'retail';
    const lines = body.items.map((i) => {
      const old = oldBy.get(String(i.bookId));
      const b = docById.get(String(i.bookId));
      if (!b) throw new AppError(404, 'An item no longer exists');
      if (!old && ['archived', 'inactive'].includes(b.status)) throw new AppError(409, `"${b.title}" is not available for sale`);
      return {
        bookId: b._id, quantity: i.quantity, discountAmount: i.discountAmount || 0, discountPercent: i.discountPercent || 0,
        unitPrice: old ? old.unitPrice : priceFor(b, priceList, (x) => x.sellingPrice), // from the MRP, like the POS
        titleSnapshot: old ? old.titleSnapshot : b.title, skuSnapshot: old ? old.skuSnapshot : b.sku,
        mrpSnapshot: old ? (old.mrpSnapshot ?? b.sellingPrice ?? old.unitPrice) : b.sellingPrice,
      };
    });

    const settings = await getSettings({ session });
    const d = resolveDiscounts({
      lines, orderDiscount: body.orderDiscount, orderDiscountPercent: body.orderDiscountPercent,
      canApply: hasPermission(user, P.DISCOUNTS_APPLY), canApprove: hasPermission(user, P.DISCOUNTS_APPROVE),
      maxPercent: settings.pos?.maxDiscountPercent ?? 10,
    });
    if (!d.ok) throw new AppError(d.status, d.error);

    // 1) the old copies go back to the shelves, 2) the new lines are taken out again (FIFO)
    const oldAllocs = sale.items.flatMap((i) => i.batchAllocations.map((a) => ({ ...a, bookId: a.bookId ?? i.bookId })));
    await restoreAllocations({ allocations: oldAllocs, referenceId: sale._id, reason: `Invoice ${sale.invoiceNumber} edited: ${body.reason}`, userId: user._id, session });

    const innerIds = docs.filter(isCombo).flatMap((x) => x.components.map((c) => c.bookId));
    const innerTitle = new Map((innerIds.length ? await books.find({ _id: { $in: innerIds } }, { session, projection: { title: 1 } }).toArray() : []).map((x) => [String(x._id), x.title]));
    const allocByBook = new Map();
    for (const l of [...d.lines].sort((a, b) => String(a.bookId).localeCompare(String(b.bookId)))) {
      allocByBook.set(String(l.bookId), (await planForLine(docById.get(String(l.bookId)), l.quantity, { session })).allocations);
    }
    const costed = d.lines.map((l) => ({ ...l, costTotal: costOfAllocations(allocByBook.get(String(l.bookId))) }));
    const totals = computeSaleTotals({ lines: costed, orderDiscount: d.orderDiscount, shippingFee: sale.shippingFee || 0 });
    assertNotBelowCost(totals.items.map((i) => ({ title: i.titleSnapshot, lineTotal: i.lineTotal, cost: i.costTotal || (docById.get(String(i.bookId))?.purchaseCost || 0) * i.quantity })), d.orderDiscount);

    const received = round2((sale.paidAmount || 0) - (sale.refundedAmount || 0));
    if (received > totals.grandTotal) {
      throw new AppError(400, `The customer has already paid ${received}, which is more than the new total ${totals.grandTotal}. Keep the total at or above what was paid, or record a return/refund instead.`);
    }
    const dueAmount = round2(totals.grandTotal - received);
    if (!sale.customerId && dueAmount > 0) throw new AppError(400, 'A walk-in invoice must be paid in full. Collect the payment or assign a registered customer first.');

    const items = totals.items.map((i) => {
      const doc = docById.get(String(i.bookId));
      const allocs = allocByBook.get(String(i.bookId));
      const combo = isCombo(doc);
      return {
        bookId: i.bookId, titleSnapshot: i.titleSnapshot, skuSnapshot: i.skuSnapshot, quantity: i.quantity,
        unitPrice: i.unitPrice, discountAmount: i.discountAmount, billShare: i.billShare, mrpSnapshot: i.mrpSnapshot ?? doc.sellingPrice ?? i.unitPrice,
        unitCostSnapshot: combo ? round2(i.costTotal / i.quantity) : averageCost(allocs), lineTotal: i.lineTotal, costTotal: i.costTotal,
        batchAllocations: allocs.map(({ batchId, quantity, unitCost, bookId }) => ({ batchId, quantity, unitCost, ...(combo && { bookId }) })),
        ...(combo && { components: doc.components.map((c) => ({ bookId: c.bookId, titleSnapshot: innerTitle.get(String(c.bookId)) || '', quantityPerUnit: c.quantity })) }),
      };
    });
    await applyAllocations({ allocations: [...allocByBook.values()].flat(), type: 'sale', referenceType: 'sale_edit', referenceId: sale._id, reason: `Invoice ${sale.invoiceNumber} edited`, userId: user._id, session });

    const now = new Date();
    const paymentStatus = dueAmount <= 0 ? 'paid' : received > 0 ? 'partial' : 'unpaid';
    const entry = {
      at: now, by: user._id, employeeSnapshot: employeeSnapshot(user), reason: body.reason,
      before: { grandTotal: sale.grandTotal, items: brief(sale.items) }, after: { grandTotal: totals.grandTotal, items: brief(items) },
    };
    await sales.updateOne({ _id: sale._id }, {
      $set: { items, subtotal: totals.subtotal, discountTotal: totals.discountTotal, grandTotal: totals.grandTotal, dueAmount, paymentStatus, editedAt: now, editedBy: user._id, updatedAt: now },
      $inc: { editCount: 1 }, $push: { editHistory: entry },
    }, { session });
    await logAudit({ actorId: user._id, action: 'invoice.edited', entityType: 'sale', entityId: sale._id, before: entry.before, after: entry.after, reason: body.reason }, { session });
    return sales.findOne({ _id: sale._id }, { session });
  });
}
