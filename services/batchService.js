import { getCollections, runInTransaction } from '../config/db.js';
import { isCombo } from '../config/combo.js';
import { AppError } from '../utils/AppError.js';
import { paging } from '../utils/helpers.js';
import { nextNumber } from './counterService.js';
import { getWarehouseId } from './warehouseService.js';
import { stockMap, stockOf } from './inventoryService.js';
import { availableOf, planFifo } from './batchMath.js';
import { round2 } from './financeMath.js';
import { logAudit } from './auditService.js';
import { getSettings } from './settingsService.js';

/*
 * Batch-wise inventory (FIFO costing).
 *   inventoryBatches  = the truth per purchase batch (remaining, reserved, landed unit cost)
 *   inventory         = aggregate per book; ALWAYS changed together with batches in one transaction
 * Every function takes the caller's `session` so the whole sale/receive/return commits or rolls back as one.
 */

const status = { $cond: [{ $eq: ['$quantityRemaining', 0] }, 'depleted', 'active'] };

// aggregate row guard: on-hand, reserved and available can never go negative
const guard = (onHand, reserved) => ({
  $and: [
    { $gte: [{ $add: ['$quantityOnHand', onHand] }, 0] },
    { $gte: [{ $add: ['$quantityReserved', reserved] }, 0] },
    { $gte: [{ $subtract: [{ $add: ['$quantityOnHand', onHand] }, { $add: ['$quantityReserved', reserved] }] }, 0] },
  ],
});

async function bumpInventory(bookId, { onHand = 0, reserved = 0 }, session) {
  const { inventory } = getCollections();
  const warehouseId = await getWarehouseId();
  if (onHand > 0) {
    await inventory.updateOne({ bookId, warehouseId }, { $setOnInsert: { quantityOnHand: 0, quantityReserved: 0, updatedAt: new Date() } }, { upsert: true, session });
  }
  const res = await inventory.updateOne(
    { bookId, warehouseId, $expr: guard(onHand, reserved) },
    { $inc: { quantityOnHand: onHand, quantityReserved: reserved }, $set: { updatedAt: new Date() } },
    { session },
  );
  if (!res.matchedCount) throw new AppError(409, 'Insufficient stock', { bookId: String(bookId) });
}

const sumByBook = (allocs, key = 'quantity') => {
  const m = new Map();
  for (const a of allocs) m.set(String(a.bookId), { bookId: a.bookId, q: (m.get(String(a.bookId))?.q || 0) + a[key] });
  return [...m.values()];
};

async function movement({ bookId, batchId, type, quantityChange, unitCost, referenceType, referenceId, reason = '', userId, session }) {
  await getCollections().stockMovements.insertOne({
    bookId, batchId, warehouseId: await getWarehouseId(), type, quantityChange, unitCost,
    referenceType, referenceId, reason, createdBy: userId || null, createdAt: new Date(),
  }, { session });
}

/** Creates a new batch (purchase receiving, opening stock, stock-count increase) */
export async function receiveBatch({ bookId, purchase = null, supplierId = null, quantity, unitCost, landedUnitCost, expiryDate = null, userId, session, source = 'purchase', reason = '' }) {
  await refuseCombo(bookId, session);
  if (!Number.isInteger(quantity) || quantity < 1) throw new AppError(400, 'Quantity must be a whole number of 1 or more');
  const landed = round2(landedUnitCost ?? unitCost);
  const { number } = await nextNumber('batch', 'BAT', { session });
  const now = new Date();
  const batch = {
    batchNumber: number, bookId, warehouseId: await getWarehouseId(),
    purchaseId: purchase?._id ?? null, supplierId, source, receivedAt: now,
    quantityReceived: quantity, quantityRemaining: quantity, quantityReserved: 0,
    expiryDate: expiryDate ? new Date(expiryDate) : null,
    unitCost: round2(unitCost), additionalCostPerUnit: round2(landed - unitCost), landedUnitCost: landed,
    status: 'active', createdBy: userId || null, createdAt: now,
  };
  const { insertedId } = await getCollections().inventoryBatches.insertOne(batch, { session });
  batch._id = insertedId;
  await bumpInventory(bookId, { onHand: quantity }, session);
  await movement({
    bookId, batchId: insertedId, type: source === 'purchase' ? 'purchase' : source === 'opening' ? 'opening' : 'adjustment',
    quantityChange: quantity, unitCost: landed, referenceType: purchase ? 'purchase' : 'adjustment',
    referenceId: purchase?._id ?? insertedId, reason, userId, session,
  });
  return batch;
}

/** Read-only FIFO plan for one book (oldest batches first, reserved copies excluded) */
/** Stock to take for ONE sale line. A combo takes its items (each allocation is tagged with the combo it was taken for). */
export async function planForLine(book, qty, { session } = {}) {
  if (!isCombo(book)) return planFor(book._id, qty, { session });
  const allocations = [];
  for (const c of book.components) allocations.push(...(await planFor(c.bookId, c.quantity * qty, { session })).allocations.map((a) => ({ ...a, forBookId: book._id })));
  return { allocations };
}

/** Online order / quotation: hold the stock of one line. A combo holds its items. */
export async function reserveLine(book, qty, { session }) {
  if (!isCombo(book)) return reserveFifo(book._id, qty, { session });
  const out = [];
  for (const c of book.components) out.push(...(await reserveFifo(c.bookId, c.quantity * qty, { session })).map((a) => ({ ...a, forBookId: book._id })));
  return out;
}

const refuseCombo = async (bookId, session) => {
  const b = await getCollections().books.findOne({ _id: bookId }, { session, projection: { isPackage: 1, components: 1, title: 1 } });
  if (isCombo(b)) throw new AppError(400, `"${b.title}" is a combo: it has no stock of its own. Add stock to the items inside it.`);
};

export async function planFor(bookId, qty, { session } = {}) {
  const warehouseId = await getWarehouseId();
  const batches = await getCollections().inventoryBatches
    .find({ bookId, warehouseId, status: 'active', quantityRemaining: { $gt: 0 } }, { session }).toArray();
  // shops that sell perishable / dated items (medicine): sell the batch that expires first and never sell an expired one
  const fefo = !!(await getSettings({ session })).catalog?.trackExpiry;
  const plan = planFifo(batches, qty, { fefo, now: new Date() });
  return { ...plan, allocations: plan.allocations.map((a) => ({ ...a, bookId })) };
}

/** Applies a plan: takes the copies out of their batches and the aggregate. Guarded, so it cannot oversell. */
export async function applyAllocations({ allocations, type = 'sale', referenceType, referenceId, reason = '', userId, session }) {
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne(
      { _id: a.batchId, $expr: { $gte: [{ $subtract: ['$quantityRemaining', '$quantityReserved'] }, a.quantity] } },
      [{ $set: { quantityRemaining: { $subtract: ['$quantityRemaining', a.quantity] }, updatedAt: '$$NOW' } }, { $set: { status } }],
      { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'Insufficient stock in batch', { batchId: String(a.batchId) });
    await movement({ bookId: a.bookId, batchId: a.batchId, type, quantityChange: -a.quantity, unitCost: a.unitCost, referenceType, referenceId, reason, userId, session });
  }
  for (const { bookId, q } of sumByBook(allocations)) await bumpInventory(bookId, { onHand: -q }, session);
}

/** Online order: reserve specific batches (FIFO). Returns the allocations to store on the order. */
export async function reserveFifo(bookId, qty, { session }) {
  const { allocations } = await planFor(bookId, qty, { session });
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne(
      { _id: a.batchId, $expr: { $gte: [{ $subtract: ['$quantityRemaining', '$quantityReserved'] }, a.quantity] } },
      { $inc: { quantityReserved: a.quantity }, $set: { updatedAt: new Date() } }, { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'Not enough stock available', { bookId: String(bookId) });
  }
  await bumpInventory(bookId, { reserved: qty }, session);
  return allocations;
}

export async function releaseAllocations(allocations, { session }) {
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne({ _id: a.batchId, quantityReserved: { $gte: a.quantity } }, { $inc: { quantityReserved: -a.quantity }, $set: { updatedAt: new Date() } }, { session });
    if (!res.matchedCount) throw new AppError(409, 'Reservation not found - stock data is inconsistent', { batchId: String(a.batchId) });
  }
  for (const { bookId, q } of sumByBook(allocations)) await bumpInventory(bookId, { reserved: -q }, session);
}

/** Order shipped: the reserved copies leave stock (reservation and stock drop together; nothing is deducted twice) */
export async function consumeReserved({ allocations, referenceType, referenceId, userId, session }) {
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne(
      { _id: a.batchId, quantityReserved: { $gte: a.quantity }, quantityRemaining: { $gte: a.quantity } },
      [{ $set: { quantityRemaining: { $subtract: ['$quantityRemaining', a.quantity] }, quantityReserved: { $subtract: ['$quantityReserved', a.quantity] } } }, { $set: { status } }],
      { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'Reserved stock is missing - cannot ship', { batchId: String(a.batchId) });
    await movement({ bookId: a.bookId, batchId: a.batchId, type: 'sale', quantityChange: -a.quantity, unitCost: a.unitCost, referenceType, referenceId, userId, session });
  }
  for (const { bookId, q } of sumByBook(allocations)) await bumpInventory(bookId, { onHand: -q, reserved: -q }, session);
}

/** Sellable return: copies go back to the batches they were sold from */
export async function returnToBatches({ allocations, referenceId, reason, userId, session }) {
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne(
      { _id: a.batchId, $expr: { $lte: [{ $add: ['$quantityRemaining', a.quantity] }, '$quantityReceived'] } },
      [{ $set: { quantityRemaining: { $add: ['$quantityRemaining', a.quantity] } } }, { $set: { status: 'active' } }],
      { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'Cannot restock: batch quantity would exceed what was received', { batchId: String(a.batchId) });
    await movement({ bookId: a.bookId, batchId: a.batchId, type: 'return', quantityChange: a.quantity, unitCost: a.unitCost, referenceType: 'return', referenceId, reason, userId, session });
  }
  for (const { bookId, q } of sumByBook(allocations)) await bumpInventory(bookId, { onHand: q }, session);
}

/** Invoice edit: the copies an invoice had taken go back into the batches they came from (logged as an adjustment, not a customer return) */
export async function restoreAllocations({ allocations, referenceId, reason, userId, session }) {
  const { inventoryBatches } = getCollections();
  for (const a of allocations) {
    const res = await inventoryBatches.updateOne(
      { _id: a.batchId, $expr: { $lte: [{ $add: ['$quantityRemaining', a.quantity] }, '$quantityReceived'] } },
      [{ $set: { quantityRemaining: { $add: ['$quantityRemaining', a.quantity] } } }, { $set: { status: 'active' } }],
      { session },
    );
    if (!res.matchedCount) throw new AppError(409, 'Cannot restore stock: batch quantity would exceed what was received', { batchId: String(a.batchId) });
    await movement({ bookId: a.bookId, batchId: a.batchId, type: 'adjustment', quantityChange: a.quantity, unitCost: a.unitCost, referenceType: 'sale_edit', referenceId, reason, userId, session });
  }
  for (const { bookId, q } of sumByBook(allocations)) await bumpInventory(bookId, { onHand: q }, session);
}

/** Damaged/unsellable return: kept out of sellable stock, tracked separately */
export async function quarantineDamaged({ allocations, returnId, reason, userId, session }) {
  const now = new Date();
  if (!allocations.length) return;
  await getCollections().damagedStock.insertMany(
    allocations.map((a) => ({ bookId: a.bookId, batchId: a.batchId, quantity: a.quantity, unitCost: a.unitCost, returnId, reason, status: 'quarantine', createdBy: userId, createdAt: now })),
    { session },
  );
}

/** Stock count / damage / opening stock. Increases need a unit cost (they create a batch). */
export async function adjustStock({ bookId, type, quantityChange, newQuantity, unitCost, expiryDate, batchId, reason, user }) {
  const { books, inventoryBatches } = getCollections();
  return runInTransaction(async (session) => {
    const book = await books.findOne({ _id: bookId }, { session });
    if (!book) throw new AppError(404, 'Item not found');
    if (isCombo(book)) throw new AppError(400, `"${book.title}" is a combo: it has no stock of its own. Change the stock of the items inside it.`);
    let delta = quantityChange;
    if (newQuantity !== undefined) delta = newQuantity - stockOf(await stockMap([bookId], { session }), bookId).onHand;
    if (!delta) throw new AppError(400, 'No change to apply');
    if (type === 'damage' && delta > 0) throw new AppError(400, 'Damaged stock must be a decrease');
    if (type === 'gift' && delta > 0) throw new AppError(400, 'A gift must be a decrease');
    if (type === 'gift' && String(reason || '').trim().length < 3) throw new AppError(400, 'Write who the gift is for (note)');

    if (delta > 0) {
      if (!(unitCost > 0)) throw new AppError(400, 'A unit cost is required when adding stock (it creates a new batch)');
      await receiveBatch({ bookId, quantity: delta, unitCost, expiryDate, userId: user._id, session, source: type === 'opening' ? 'opening' : 'adjustment', reason });
    } else {
      const q = -delta;
      let allocations;
      if (batchId) {
        const b = await inventoryBatches.findOne({ _id: batchId, bookId }, { session });
        if (!b) throw new AppError(404, 'Batch not found for this item');
        if (availableOf(b) < q) throw new AppError(409, 'Not enough unreserved stock in that batch');
        allocations = [{ bookId, batchId: b._id, quantity: q, unitCost: b.landedUnitCost }];
      } else {
        allocations = (await planFor(bookId, q, { session })).allocations;
      }
      await applyAllocations({ allocations, type: type === 'damage' ? 'damage' : type === 'gift' ? 'gift' : 'adjustment', referenceType: 'adjustment', referenceId: bookId, reason, userId: user._id, session });
    }
    await logAudit({ actorId: user._id, action: `stock.${type}`, entityType: 'book', entityId: bookId, after: { quantityChange: delta, batchId: batchId || null }, reason }, { session });
    return { bookId, delta };
  });
}

export async function listBatches(q) {
  const { inventoryBatches } = getCollections();
  const { page, limit, skip } = paging(q, 25);
  const f = {};
  if (q.bookId) f.bookId = q.bookId;
  if (q.status) f.status = q.status;
  const [items, total] = await Promise.all([
    inventoryBatches.aggregate([
      { $match: f }, { $sort: { receivedAt: -1, _id: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: { from: 'books', localField: 'bookId', foreignField: '_id', as: 'b', pipeline: [{ $project: { title: 1, sku: 1 } }] } },
      { $addFields: { book: { $first: '$b' } } }, { $project: { b: 0 } },
    ]).toArray(),
    inventoryBatches.countDocuments(f),
  ]);
  return { items, total, page, pages: Math.ceil(total / limit) };
}

/** Aggregate inventory must equal the sum of its batches. Returns every mismatch (empty = consistent). */
export async function checkConsistency() {
  const { inventoryBatches, inventory } = getCollections();
  const sums = await inventoryBatches.aggregate([{ $group: { _id: '$bookId', remaining: { $sum: '$quantityRemaining' }, reserved: { $sum: '$quantityReserved' } } }]).toArray();
  const rows = await inventory.find({}).toArray();
  const inv = new Map(rows.map((r) => [String(r.bookId), r]));
  const problems = [];
  for (const s of sums) {
    const r = inv.get(String(s._id));
    if (!r || r.quantityOnHand !== s.remaining || r.quantityReserved !== s.reserved) {
      problems.push({ bookId: s._id, batches: { remaining: s.remaining, reserved: s.reserved }, inventory: r ? { onHand: r.quantityOnHand, reserved: r.quantityReserved } : null });
    }
    inv.delete(String(s._id));
  }
  for (const r of inv.values()) if (r.quantityOnHand !== 0 || r.quantityReserved !== 0) problems.push({ bookId: r.bookId, batches: null, inventory: { onHand: r.quantityOnHand, reserved: r.quantityReserved } });
  return problems;
}

/** New stock for many items at once. All rows are saved, or none. */
export async function addStockBulk({ items, reason, user }) {
  const { books } = getCollections();
  if (new Set(items.map((i) => String(i.bookId))).size !== items.length) throw new AppError(400, 'The same item is in the list twice');
  return runInTransaction(async (session) => {
    const docs = await books.find({ _id: { $in: items.map((i) => i.bookId) } }, { session }).toArray();
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    let units = 0;
    for (const row of items) {
      const book = byId.get(String(row.bookId));
      if (!book) throw new AppError(404, 'An item in the list no longer exists');
      if (isCombo(book)) throw new AppError(400, `"${book.title}" is a combo: it has no stock of its own`);
      await receiveBatch({ bookId: book._id, quantity: row.quantity, unitCost: row.unitCost, userId: user._id, session, source: 'adjustment', reason });
      units += row.quantity;
    }
    await logAudit({ actorId: user._id, action: 'stock.bulk_added', entityType: 'book', after: { items: items.length, units }, reason }, { session });
    return { items: items.length, units };
  });
}
