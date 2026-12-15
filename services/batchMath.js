// Pure FIFO batch logic (no database) so it can be unit-tested.
import { AppError } from '../utils/AppError.js';
import { fromCents, toCents } from './financeMath.js';

const byFifo = (a, b) => (new Date(a.receivedAt) - new Date(b.receivedAt)) || String(a._id).localeCompare(String(b._id));

export const availableOf = (b) => (b.quantityRemaining || 0) - (b.quantityReserved || 0);

export const costOfAllocations = (allocs) =>
  fromCents(allocs.reduce((s, a) => s + toCents(a.unitCost) * a.quantity, 0));

/**
 * Takes `qty` copies from the oldest batches first.
 * batches: [{ _id, receivedAt, quantityRemaining, quantityReserved, landedUnitCost }]
 * returns { allocations: [{ batchId, quantity, unitCost }], costTotal }
 */
export function planFifo(batches, qty, { fefo = false, now = new Date() } = {}) {
  if (!Number.isInteger(qty) || qty < 1) throw new AppError(400, 'Quantity must be a whole number of 1 or more');
  const allocations = [];
  let need = qty;
  // with expiry tracking: expired batches are never sold, and the batch that expires first goes first
  const usable = fefo ? batches.filter((b) => !b.expiryDate || new Date(b.expiryDate) >= now) : batches;
  const order = fefo
    ? (a, b) => (a.expiryDate ? new Date(a.expiryDate).getTime() : Infinity) - (b.expiryDate ? new Date(b.expiryDate).getTime() : Infinity) || byFifo(a, b)
    : byFifo;
  for (const b of [...usable].sort(order)) {
    if (need === 0) break;
    const take = Math.min(availableOf(b), need);
    if (take > 0) { allocations.push({ batchId: b._id, quantity: take, unitCost: b.landedUnitCost }); need -= take; }
  }
  if (need > 0) throw new AppError(409, 'Insufficient stock', { short: need });
  return { allocations, costTotal: costOfAllocations(allocations) };
}

/**
 * Splits a return across the batches the books were originally sold from.
 * soldAllocations: [{ batchId, quantity, unitCost }]; returnedByBatch: Map(batchIdString -> qty already returned)
 */
export function planReturn(soldAllocations, returnedByBatch, qty) {
  let need = qty;
  const out = [];
  for (const a of soldAllocations) {
    if (need === 0) break;
    const room = a.quantity - (returnedByBatch.get(String(a.batchId)) || 0);
    const take = Math.min(room, need);
    if (take > 0) { out.push({ batchId: a.batchId, quantity: take, unitCost: a.unitCost }); need -= take; }
  }
  if (need > 0) throw new AppError(400, 'Return quantity exceeds quantity sold');
  return out;
}

/** Average unit cost across allocations (display only; the exact cost is the sum of allocations) */
export const averageCost = (allocs) => {
  const q = allocs.reduce((s, a) => s + a.quantity, 0);
  return q ? fromCents(Math.round(toCents(costOfAllocations(allocs)) / q)) : 0;
};
