import 'dotenv/config';
import { connectDB, closeDB, getCollections, runInTransaction } from '../config/db.js';
import { getWarehouseId } from '../services/warehouseService.js';
import { nextNumber } from '../services/counterService.js';

// One-time: turns pre-batch stock into one "opening" batch per book (cost = the book's current purchaseCost).
// Safe to re-run: books that already have batches are skipped. Cancel/ship open online orders BEFORE running it,
// because old reservations carry no batch information.
await connectDB();
const { inventory, inventoryBatches, books, orders } = getCollections();
const open = await orders.countDocuments({ orderStatus: { $in: ['placed', 'confirmed', 'processing'] }, reservations: { $exists: false } });
if (open) { console.error(`Stop: ${open} open online orders have no batch reservations. Finish or cancel them first.`); await closeDB(); process.exit(1); }
const warehouseId = await getWarehouseId();
let n = 0;
for await (const row of inventory.find({ quantityOnHand: { $gt: 0 } })) {
  if (await inventoryBatches.countDocuments({ bookId: row.bookId })) continue;
  const book = await books.findOne({ _id: row.bookId });
  await runInTransaction(async (session) => {
    const { number } = await nextNumber('batch', 'BAT', { session });
    const cost = book?.purchaseCost || 0;
    await inventoryBatches.insertOne({
      batchNumber: number, bookId: row.bookId, warehouseId, purchaseId: null, supplierId: null, source: 'opening', receivedAt: new Date(0),
      quantityReceived: row.quantityOnHand, quantityRemaining: row.quantityOnHand, quantityReserved: row.quantityReserved || 0,
      unitCost: cost, additionalCostPerUnit: 0, landedUnitCost: cost, status: 'active', createdBy: null, createdAt: new Date(),
    }, { session });
  });
  n += 1;
}
console.log(`Created opening batches for ${n} books.`);
await closeDB();
