import { getCollections } from '../config/db.js';
import { dhakaYear } from '../utils/dateRange.js';

// Atomic counter that never restarts. The number shows the current year, and counting carries on across years:
// nextNumber('invoice','INV') -> INV-26-001 ... INV-26-150, then in 2027 INV-27-151.
// Inside a transaction an aborted request rolls the counter back too, so numbers have no gaps.
export async function nextNumber(name, prefix, { session, counters } = {}) {
  const invoiceCounters = counters || getCollections().invoiceCounters; // `counters` lets a test pass an in-memory stand-in
  const id = `run-${name}`;
  if (!(await invoiceCounters.findOne({ _id: id }, { session }))) {
    // first use: carry on after the highest number the old yearly counters (invoice-2026 ...) reached
    const old = await invoiceCounters.find({ _id: new RegExp(`^${name}-\\d{4}$`) }, { session }).toArray();
    const seed = old.reduce((m, d) => Math.max(m, d.lastNumber || 0), 0);
    await invoiceCounters.updateOne({ _id: id }, { $setOnInsert: { lastNumber: seed, prefix } }, { upsert: true, session });
  }
  const doc = await invoiceCounters.findOneAndUpdate(
    { _id: id },
    { $inc: { lastNumber: 1 }, $set: { updatedAt: new Date(), prefix } },
    { returnDocument: 'after', session },
  );
  const yy = String(dhakaYear()).slice(-2);
  return { number: `${prefix}-${yy}-${String(doc.lastNumber).padStart(3, '0')}`, sequence: doc.lastNumber };
}

// Never resets (used for SKUs). nextSequence('sku') -> 1, 2, 3 ...
export async function nextSequence(name, { session } = {}) {
  const doc = await getCollections().invoiceCounters.findOneAndUpdate(
    { _id: `seq-${name}` },
    { $inc: { lastNumber: 1 }, $set: { updatedAt: new Date() } },
    { upsert: true, returnDocument: 'after', session },
  );
  return doc.lastNumber;
}

// Takes "count" numbers in one step and returns the first of them (bulk entry).
export async function nextSequenceBlock(name, count) {
  const doc = await getCollections().invoiceCounters.findOneAndUpdate(
    { _id: `seq-${name}` },
    { $inc: { lastNumber: count }, $set: { updatedAt: new Date() } },
    { upsert: true, returnDocument: 'after' },
  );
  return doc.lastNumber - count + 1;
}
