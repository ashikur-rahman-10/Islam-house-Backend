import { ObjectId } from 'mongodb';
import { getCollections, runInTransaction } from '../config/db.js';
import { COST_CATEGORIES } from '../config/productionCategories.js';
import { summarize } from './productionMath.js';
import { AppError } from '../utils/AppError.js';
import { paging } from '../utils/helpers.js';
import { round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { receiveBatch } from './batchService.js';
import { payNow } from './purchaseService.js';
import { logAudit } from './auditService.js';
import { getSettings } from './settingsService.js';
import { isCombo } from '../config/combo.js';

/**
 * A production job = one printing of one book. Every cost (paper, printing, binding ...) is a line with a vendor.
 * Costs are NOT expenses: when the job is finished, all costs are added up and divided by the good copies to give
 * one unit cost, and the copies go into stock as a normal FIFO batch. The cost reaches profit only when copies are sold.
 * Paying a vendor reduces what we owe them (supplier balance) and the cash/bank account - it never touches expenses.
 */
const getOpen = async (jobId, session) => {
  const job = await getCollections().productionJobs.findOne({ _id: jobId }, { session });
  if (!job) throw new AppError(404, 'Production job not found');
  if (job.status !== 'open') throw new AppError(409, `This job is ${job.status}, so its costs can no longer be changed`);
  return job;
};

export async function createJob({ user, body }) {
  const { books, productionJobs } = getCollections();
  const book = await books.findOne({ _id: body.bookId });
  if (!book) throw new AppError(404, 'Book not found');
  if (isCombo(book)) throw new AppError(400, 'A package cannot be printed: choose one of the books inside it');
  const { number } = await nextNumber('production-job', 'JOB');
  const now = new Date();
  const job = {
    jobNumber: number, bookId: book._id, bookTitle: book.title, title: body.title || book.title, plannedCopies: body.plannedCopies,
    status: 'open', lines: [], note: body.note || '', createdBy: user._id, createdAt: now, updatedAt: now,
  };
  const { insertedId } = await productionJobs.insertOne(job);
  await logAudit({ actorId: user._id, action: 'production.created', entityType: 'productionJob', entityId: insertedId, after: { jobNumber: number, bookTitle: book.title, plannedCopies: body.plannedCopies } });
  return summarize({ ...job, _id: insertedId });
}

export async function addLine({ user, jobId, body }) {
  const { productionJobs, suppliers } = getCollections();
  return runInTransaction(async (session) => {
    await getOpen(jobId, session);
    const vendor = await suppliers.findOne({ _id: body.vendorId, status: 'active' }, { session });
    if (!vendor) throw new AppError(404, 'Vendor not found. Add the workshop under Purchases & suppliers first.');
    const amount = round2(body.amount);
    if (body.pay && round2(body.pay.amount) > amount) throw new AppError(400, 'The amount paid now is more than the cost');
    const line = {
      _id: new ObjectId(), category: body.category, vendorId: vendor._id, vendorName: vendor.name, description: body.description || '',
      amount, paidAmount: 0, createdBy: user._id, createdAt: new Date(),
    };
    const upd = await productionJobs.updateOne({ _id: jobId, status: 'open' }, { $push: { lines: line }, $set: { updatedAt: new Date() } }, { session });
    if (!upd.matchedCount) throw new AppError(409, 'The job changed. Please try again.');
    if (body.pay) {
      await payNow({ supplierId: vendor._id, amount: body.pay.amount, method: body.pay.method, accountId: body.pay.accountId, reference: body.pay.reference, user, session, jobId, lineId: line._id });
      await productionJobs.updateOne({ _id: jobId }, { $set: { 'lines.$[l].paidAmount': round2(body.pay.amount) } }, { session, arrayFilters: [{ 'l._id': line._id }] });
    }
    return summarize(await productionJobs.findOne({ _id: jobId }, { session }));
  });
}

export async function removeLine({ user, jobId, lineId }) {
  const { productionJobs } = getCollections();
  const r = await productionJobs.updateOne(
    { _id: jobId, status: 'open', lines: { $elemMatch: { _id: lineId, paidAmount: 0 } } },
    { $pull: { lines: { _id: lineId } }, $set: { updatedAt: new Date() } },
  );
  if (!r.matchedCount) throw new AppError(409, 'This cost cannot be removed: the job is not open, or money was already paid on it');
  await logAudit({ actorId: user._id, action: 'production.line_removed', entityType: 'productionJob', entityId: jobId, after: { lineId } });
  return summarize(await productionJobs.findOne({ _id: jobId }));
}

/** Pay a vendor for one cost line (part or all of what is still due). Works on open and finished jobs. */
export async function payLine({ user, jobId, lineId, body }) {
  const { productionJobs } = getCollections();
  return runInTransaction(async (session) => {
    const job = await productionJobs.findOne({ _id: jobId }, { session });
    if (!job) throw new AppError(404, 'Production job not found');
    if (job.status === 'cancelled') throw new AppError(409, 'This job was cancelled');
    const line = job.lines.find((l) => String(l._id) === String(lineId));
    if (!line) throw new AppError(404, 'Cost line not found');
    const amount = round2(body.amount);
    if (amount > round2(line.amount - line.paidAmount)) throw new AppError(400, 'This is more than the amount still due on this line');
    const upd = await productionJobs.updateOne(
      { _id: jobId, lines: { $elemMatch: { _id: line._id, paidAmount: line.paidAmount } } },
      { $set: { 'lines.$.paidAmount': round2(line.paidAmount + amount), updatedAt: new Date() } }, { session },
    );
    if (!upd.matchedCount) throw new AppError(409, 'Someone else just changed this line. Please refresh and try again.');
    await payNow({ supplierId: line.vendorId, amount, method: body.method, accountId: body.accountId, reference: body.reference, user, session, jobId, lineId: line._id });
    return summarize(await productionJobs.findOne({ _id: jobId }, { session }));
  });
}

/** Finish the job: total cost / good copies = unit cost, and the copies enter stock as one new batch. */
export async function completeJob({ user, jobId, body }) {
  const { productionJobs, books } = getCollections();
  return runInTransaction(async (session) => {
    const job = await getOpen(jobId, session);
    if (!job.lines.length) throw new AppError(400, 'Add at least one cost before finishing the job');
    if ((await getSettings({ session })).catalog?.trackExpiry && !body.expiryDate) throw new AppError(400, 'Enter an expiry date (expiry tracking is on)');
    const totalCost = round2(job.lines.reduce((s, l) => s + l.amount, 0));
    const unitCost = round2(totalCost / body.goodCopies);
    const done = await productionJobs.findOneAndUpdate({ _id: jobId, status: 'open' },
      { $set: { status: 'completed', goodCopies: body.goodCopies, unitCost, totalCostAtCompletion: totalCost, completedAt: new Date(), completedBy: user._id, updatedAt: new Date() } },
      { session, returnDocument: 'after' });
    if (!done) throw new AppError(409, 'This job was already finished or cancelled');
    const batch = await receiveBatch({
      bookId: job.bookId, quantity: body.goodCopies, unitCost, landedUnitCost: unitCost, expiryDate: body.expiryDate || null,
      userId: user._id, session, source: 'production', reason: `Printed: ${job.jobNumber}`,
    });
    await productionJobs.updateOne({ _id: jobId }, { $set: { batchId: batch._id } }, { session });
    await books.updateOne({ _id: job.bookId }, { $set: { purchaseCost: unitCost, updatedAt: new Date() } }, { session });
    await logAudit({ actorId: user._id, action: 'production.completed', entityType: 'productionJob', entityId: jobId, after: { jobNumber: job.jobNumber, totalCost, goodCopies: body.goodCopies, unitCost } }, { session });
    return summarize(await productionJobs.findOne({ _id: jobId }, { session }));
  });
}

export async function cancelJob({ user, jobId, reason }) {
  const { productionJobs } = getCollections();
  const job = await getOpen(jobId);
  if (job.lines.some((l) => l.paidAmount > 0)) throw new AppError(409, 'Money was already paid on this job, so it cannot be cancelled');
  const r = await productionJobs.updateOne({ _id: jobId, status: 'open' }, { $set: { status: 'cancelled', cancelReason: reason, updatedAt: new Date() } });
  if (!r.matchedCount) throw new AppError(409, 'The job changed. Please try again.');
  await logAudit({ actorId: user._id, action: 'production.cancelled', entityType: 'productionJob', entityId: jobId, reason });
  return { ok: true };
}

export async function getJob(jobId) {
  const job = await getCollections().productionJobs.findOne({ _id: jobId });
  if (!job) throw new AppError(404, 'Production job not found');
  return summarize(job);
}

export async function listJobs(q) {
  const { productionJobs } = getCollections();
  const { page, limit, skip } = paging(q, 20);
  const filter = q.status ? { status: q.status } : {};
  const [items, total] = await Promise.all([
    productionJobs.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(),
    productionJobs.countDocuments(filter),
  ]);
  return { items: items.map(summarize), total, page, pages: Math.ceil(total / limit), categories: COST_CATEGORIES };
}
