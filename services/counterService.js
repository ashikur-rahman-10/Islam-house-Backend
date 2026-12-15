import { getCollections } from '../config/db.js';
import { dhakaYear } from '../utils/dateRange.js';

// Atomic yearly counter. Inside a transaction an aborted request rolls the counter
// back too, so numbers have no gaps. e.g. nextNumber('invoice','INV') -> INV-2026-000001
export async function nextNumber(name, prefix, { session } = {}) {
  const year = dhakaYear();
  const doc = await getCollections().invoiceCounters.findOneAndUpdate(
    { _id: `${name}-${year}` },
    { $inc: { lastNumber: 1 }, $set: { updatedAt: new Date() }, $setOnInsert: { prefix, fiscalYear: year } },
    { upsert: true, returnDocument: 'after', session },
  );
  return { number: `${prefix}-${year}-${String(doc.lastNumber).padStart(6, '0')}`, sequence: doc.lastNumber };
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
