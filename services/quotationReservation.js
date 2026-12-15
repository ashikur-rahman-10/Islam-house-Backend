import { getCollections, runInTransaction } from '../config/db.js';
import { canReserve } from '../config/quotationFlow.js';
import { AppError } from '../utils/AppError.js';
import { reserveLine, releaseAllocations } from './batchService.js';
import { logAudit } from './auditService.js';

/** Gives the held stock back inside the caller's transaction. Returns true when something was released. */
export async function releaseInSession(q, { session, userId = null, note = 'Reservation released' }) {
  if (!q.reservation) return false;
  await releaseAllocations(q.reservation.allocations || [], { session });
  await getCollections().quotations.updateOne(
    { _id: q._id },
    { $set: { reservation: null, updatedAt: new Date() }, $push: { history: { status: q.status, by: userId, at: new Date(), note } } },
    { session },
  );
  return true;
}

export async function reserveForQuotation({ user, id }) {
  const { quotations } = getCollections();
  return runInTransaction(async (session) => {
    const q = await quotations.findOne({ _id: id }, { session });
    if (!q) throw new AppError(404, 'Quotation not found');
    const chk = canReserve(q, new Date());
    if (!chk.ok) throw new AppError(409, chk.error);
    const allocations = [];
    const docs = await getCollections().books.find({ _id: { $in: q.lines.map((l) => l.bookId) } }, { session }).toArray();
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    for (const l of q.lines) allocations.push(...(await reserveLine(byId.get(String(l.bookId)) || { _id: l.bookId }, l.quantity, { session }))); // refuses when stock is short; a combo holds its items
    const now = new Date();
    const res = await quotations.updateOne(
      { _id: id, reservation: null, status: { $in: ['approved', 'accepted'] } },
      { $set: { reservation: { allocations, reservedAt: now, reservedBy: user._id, until: q.validUntil }, updatedAt: now }, $push: { history: { status: q.status, by: user._id, at: now, note: 'Stock reserved' } } },
      { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'The quotation changed while reserving. Try again.');
    await logAudit({ actorId: user._id, action: 'quotation.stock_reserved', entityType: 'quotation', entityId: id, after: { items: q.lines.length, until: q.validUntil } }, { session });
    return quotations.findOne({ _id: id }, { session });
  });
}

export async function releaseForQuotation({ user, id }) {
  const { quotations } = getCollections();
  return runInTransaction(async (session) => {
    const q = await quotations.findOne({ _id: id }, { session });
    if (!q) throw new AppError(404, 'Quotation not found');
    if (!q.reservation) throw new AppError(409, 'No stock is reserved for this quotation');
    await releaseInSession(q, { session, userId: user._id, note: 'Stock released' });
    await logAudit({ actorId: user._id, action: 'quotation.stock_released', entityType: 'quotation', entityId: id }, { session });
    return quotations.findOne({ _id: id }, { session });
  });
}

/** Quotations past their valid-until date give their stock back and are marked expired. Safe to call any time. */
export async function releaseExpiredReservations() {
  const { quotations } = getCollections();
  const due = await quotations.find({ reservation: { $ne: null }, validUntil: { $lt: new Date() } }, { projection: { _id: 1 } }).limit(100).toArray();
  let released = 0;
  for (const { _id } of due) {
    await runInTransaction(async (session) => {
      const q = await quotations.findOne({ _id }, { session });
      if (!q?.reservation || ['converted'].includes(q.status)) return;
      await releaseInSession(q, { session, note: 'Valid-until date passed' });
      if (['pending_approval', 'approved', 'accepted'].includes(q.status)) {
        await quotations.updateOne({ _id, status: q.status }, { $set: { status: 'expired' }, $push: { history: { status: 'expired', by: null, at: new Date(), note: 'Valid-until date passed' } } }, { session });
      }
      await logAudit({ actorId: null, action: 'quotation.reservation_expired', entityType: 'quotation', entityId: _id }, { session });
      released += 1;
    });
  }
  return released;
}

/** Used when the Super Admin switches the feature off: nothing stays locked behind a disabled screen. */
export async function releaseAllReservations(actor) {
  const { quotations } = getCollections();
  const all = await quotations.find({ reservation: { $ne: null } }, { projection: { _id: 1 } }).toArray();
  for (const { _id } of all) {
    await runInTransaction(async (session) => {
      const q = await quotations.findOne({ _id }, { session });
      if (q?.reservation && q.status !== 'converted') await releaseInSession(q, { session, userId: actor._id, note: 'Released: feature turned off' });
    });
  }
  return all.length;
}

export const activeReservationCount = () => getCollections().quotations.countDocuments({ reservation: { $ne: null } });
