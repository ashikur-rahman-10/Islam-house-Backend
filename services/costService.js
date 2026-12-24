import { getCollections } from '../config/db.js';

/** Cost of one copy of each item: the higher of the cost written on it and the dearest batch still in stock. */
export async function itemCosts(books) {
  const rows = await getCollections().inventoryBatches.aggregate([
    { $match: { bookId: { $in: books.map((b) => b._id).filter(Boolean) }, status: 'active', quantityRemaining: { $gt: 0 } } },
    { $group: { _id: '$bookId', cost: { $max: '$landedUnitCost' } } },
  ]).toArray();
  const batch = new Map(rows.map((r) => [String(r._id), r.cost]));
  return new Map(books.map((b) => [String(b._id), Math.max(b.purchaseCost || 0, batch.get(String(b._id)) || 0)]));
}
