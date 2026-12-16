import { getCollections, runInTransaction } from '../config/db.js';
import { employeeSnapshot } from '../config/employeeAuth.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { escapeRegex, paging, scopedKey } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { computeReturnSettlement, lineRefund, round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { quarantineDamaged, returnToBatches } from './batchService.js';
import { costOfAllocations, planReturn } from './batchMath.js';
import { applySaleDelta, recordRefund } from './paymentService.js';
import { logAudit } from './auditService.js';

/**
 * Return policy: the returned value first reduces what the customer still owes;
 * only any excess (money actually paid) is refunded via the chosen method.
 * Net sales, inventory (if restocked) and cash all change in the same transaction.
 */
export async function createReturn({ user, body }) {
  const { returns, sales, orders } = getCollections();
  const key = scopedKey(user, body.requestId);

  const { doc, duplicate } = await withIdempotency(returns, key, () => runInTransaction(async (session) => {
    const sale = await sales.findOne({ _id: body.invoiceId }, { session });
    if (!sale) throw new AppError(404, 'Invoice not found');

    const prev = await returns.find({ invoiceId: sale._id, status: 'approved' }, { session }).toArray();
    const prevQty = new Map(); const prevRefund = new Map(); const prevByBatch = new Map(); // bookId -> Map(batchId -> qty)
    for (const r of prev) for (const i of r.items) {
      const k = String(i.bookId);
      prevQty.set(k, (prevQty.get(k) || 0) + i.quantity);
      prevRefund.set(k, round2((prevRefund.get(k) || 0) + i.refundAmount));
      const m = prevByBatch.get(k) || new Map();
      for (const a of i.allocations || []) m.set(String(a.batchId), (m.get(String(a.batchId)) || 0) + a.quantity);
      prevByBatch.set(k, m);
    }

    const seen = new Set();
    const items = body.items.map((r) => {
      const k = String(r.bookId);
      if (seen.has(k)) throw new AppError(400, 'Each item may appear once per return');
      seen.add(k);
      const line = sale.items.find((i) => String(i.bookId) === k);
      if (!line) throw new AppError(400, 'This item is not on the invoice');
      const refundAmount = lineRefund({
        lineTotal: line.lineTotal, qtySold: line.quantity, alreadyReturnedQty: prevQty.get(k) || 0,
        alreadyRefunded: prevRefund.get(k) || 0, qty: r.quantity,
      });
      if (!line.batchAllocations?.length) throw new AppError(409, 'This invoice has no batch cost allocation, so it cannot be returned automatically');
      // the return is tied to the batches the books were originally sold from
      let allocations;
      if (line.components?.length) { // a combo: every item inside goes back in its own batches, in the amount that was in one package
        const byItem = new Map();
        for (const a of line.batchAllocations) { const ik = String(a.bookId); byItem.set(ik, [...(byItem.get(ik) || []), a]); }
        allocations = line.components.flatMap((c) => planReturn(byItem.get(String(c.bookId)) || [], prevByBatch.get(k) || new Map(), r.quantity * c.quantityPerUnit).map((a) => ({ ...a, bookId: c.bookId })));
      } else {
        allocations = planReturn(line.batchAllocations, prevByBatch.get(k) || new Map(), r.quantity).map((a) => ({ ...a, bookId: line.bookId }));
      }
      const sellable = r.condition === 'sellable';
      return {
        bookId: line.bookId, titleSnapshot: line.titleSnapshot, quantity: r.quantity, refundAmount,
        condition: r.condition, restock: sellable,
        costRestored: sellable ? costOfAllocations(allocations) : 0,       // cost returned to stock
        damagedCost: sellable ? 0 : costOfAllocations(allocations),        // stays in COGS as a loss
        allocations: allocations.map(({ batchId, quantity, unitCost, bookId }) => ({ batchId, quantity, unitCost, ...(line.components?.length && { bookId }) })),
      };
    });

    const returnValue = round2(items.reduce((s, i) => s + i.refundAmount, 0));
    const settle = computeReturnSettlement({ ...sale, returnValue });
    if (settle.refund > 0 && !body.refund?.method) {
      throw new AppError(400, `The customer has paid ${settle.refund} more than the new total - choose a refund method`);
    }

    const { number } = await nextNumber('return', 'RET', { session });
    const now = new Date();
    const ret = {
      returnNumber: number, invoiceId: sale._id, invoiceNumber: sale.invoiceNumber, customerId: sale.customerId,
      items, totalRefund: returnValue, dueReduction: round2(returnValue - settle.refund), cashRefund: settle.refund,
      refundMethod: settle.refund > 0 ? body.refund.method : null, reason: body.reason || '',
      status: 'approved', createdBy: user._id, employeeSnapshot: employeeSnapshot(user), createdAt: now, ...(key && { idempotencyKey: key }),
    };
    const { insertedId } = await returns.insertOne(ret, { session });
    ret._id = insertedId;

    await applySaleDelta(sale._id, { returned: returnValue }, { session });
    if (settle.refund > 0) {
      await recordRefund({ sale, amount: settle.refund, method: body.refund.method, accountId: body.refund.accountId, transactionReference: body.refund.transactionReference, user, returnId: insertedId, session });
    }
    const withBook = (i) => i.allocations.map((a) => ({ bookId: i.bookId, ...a })); // a combo's allocations already carry the item they belong to
    const sellableAllocs = items.filter((x) => x.restock).flatMap(withBook);
    const damagedAllocs = items.filter((x) => !x.restock).flatMap(withBook);
    if (sellableAllocs.length) await returnToBatches({ allocations: sellableAllocs, referenceId: insertedId, reason: body.reason || '', userId: user._id, session });
    await quarantineDamaged({ allocations: damagedAllocs, returnId: insertedId, reason: body.reason || '', userId: user._id, session });

    if (sale.orderId) {
      const soldQty = sale.items.reduce((s, i) => s + i.quantity, 0);
      const retQty = [...prevQty.values()].reduce((s, q) => s + q, 0) + items.reduce((s, i) => s + i.quantity, 0);
      if (retQty >= soldQty) await orders.updateOne({ _id: sale.orderId }, { $set: { orderStatus: 'returned', updatedAt: now } }, { session });
    }
    await logAudit({ actorId: user._id, action: 'return.created', entityType: 'return', entityId: insertedId, after: { returnNumber: number, totalRefund: returnValue, cashRefund: settle.refund }, reason: body.reason }, { session });
    return ret;
  }));
  return { return: doc, duplicate };
}

export async function listReturns(q) {
  const { returns } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = q.invoiceId ? { invoiceId: q.invoiceId } : {};
  if (q.q) { const rx = new RegExp(escapeRegex(String(q.q).trim()), 'i'); filter.$or = [{ invoiceNumber: rx }, { returnNumber: rx }]; }
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.createdAt = { $gte: start, $lt: end }; }
  const [items, total, sums] = await Promise.all([
    returns.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    returns.countDocuments(filter),
    returns.aggregate([{ $match: { ...filter, status: 'approved' } }, { $group: { _id: null, refund: { $sum: '$totalRefund' }, pcs: { $sum: { $sum: '$items.quantity' } } } }]).toArray(),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit), totalRefund: round2(sums[0]?.refund || 0), totalPcs: sums[0]?.pcs || 0 };
}
