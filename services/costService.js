import { ObjectId } from 'mongodb';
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

/** What one copy cost last time: the newest batch, else the cost written on the item. Used to pre-fill stock forms. */
export async function lastCosts(ids) {
  const list = [...new Set(String(ids || '').split(',').filter((x) => /^[a-f0-9]{24}$/i.test(x)))].slice(0, 100).map((x) => new ObjectId(x));
  const { books, inventoryBatches } = getCollections();
  const [docs, batches] = await Promise.all([
    books.find({ _id: { $in: list } }, { projection: { purchaseCost: 1 } }).toArray(),
    inventoryBatches.aggregate([{ $match: { bookId: { $in: list }, landedUnitCost: { $gt: 0 } } }, { $sort: { receivedAt: -1, _id: -1 } }, { $group: { _id: '$bookId', cost: { $first: '$landedUnitCost' } } }]).toArray(),
  ]);
  const last = new Map(batches.map((b) => [String(b._id), b.cost]));
  return { costs: Object.fromEntries(docs.map((d) => [String(d._id), last.get(String(d._id)) || d.purchaseCost || 0])) };
}
