// Discount on many items at once (an occasion offer or a plain discount), and its removal.
import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { belowCost, discountedPrice } from '../utils/priceRules.js';
import { normalizeSearch } from '../utils/search.js';
import { itemCosts } from './costService.js';

const notArchived = { status: { $ne: 'archived' } };
const restored = (b) => ({ salePrice: b.offer?.previous?.salePrice ?? null, discountType: b.offer?.previous?.discountType ?? null, discountValue: b.offer?.previous?.discountValue ?? null, offer: null });

export async function discountList() {
  const rows = await getCollections().books.find(notArchived, { projection: { title: 1, titleAlt: 1, sku: 1, sellingPrice: 1, salePrice: 1, offer: 1 } }).sort({ title: 1 }).limit(5000).toArray();
  return rows.map((b) => ({ _id: b._id, sku: b.sku, title: b.title, search: normalizeSearch(`${b.title} ${b.titleAlt || ''} ${b.sku}`), mrp: b.sellingPrice, salePrice: b.salePrice, offer: b.offer?.name || '', endsAt: b.offer?.endsAt || null }));
}

const target = (ids, all) => {
  if (all) return notArchived;
  if (!ids?.length) throw new AppError(400, 'Choose at least one item');
  return { ...notArchived, _id: { $in: ids } };
};

export async function applyDiscount({ ids, all, type, value, name = '', endsOn = null }) {
  if (type === 'percent' && value >= 100) throw new AppError(400, 'A percent discount must be below 100');
  const endsAt = endsOn ? new Date(`${endsOn}T23:59:59+06:00`) : null;
  if (endsAt && endsAt < new Date()) throw new AppError(400, 'The end date is already over');
  const { books } = getCollections();
  const rows = await books.find(target(ids, all)).toArray();
  const costs = await itemCosts(rows);
  const skipped = [];
  const writes = [];
  const changed = [];
  for (const b of rows) {
    const salePrice = discountedPrice(b.sellingPrice, type, value);
    if (salePrice === null || belowCost(salePrice, costs.get(String(b._id)))) {
      skipped.push({ title: b.title, reason: salePrice === null ? 'The discount is as big as the price or too small' : 'The price would be below cost' });
      continue;
    }
    // an offer with a name or an end date remembers what was there before it
    const previous = b.offer?.previous ?? { salePrice: b.salePrice ?? null, discountType: b.discountType ?? null, discountValue: b.discountValue ?? null };
    const offer = name || endsAt ? { name, endsAt, previous } : null;
    const set = { salePrice, discountType: type, discountValue: value, offer };
    changed.push({ before: b, after: { ...b, ...set } });
    writes.push({ updateOne: { filter: { _id: b._id }, update: { $set: { ...set, updatedAt: new Date() } } } });
  }
  if (writes.length) await books.bulkWrite(writes);
  return { updated: writes.length, skipped, changed };
}

export async function removeDiscount({ ids, all }) {
  const { books } = getCollections();
  const rows = await books.find(target(ids, all)).toArray();
  const costs = await itemCosts(rows);
  const changed = [];
  const writes = rows.filter((b) => b.salePrice != null || b.offer).map((b) => {
    const set = restored(b);
    if (belowCost(set.salePrice, costs.get(String(b._id)))) Object.assign(set, { salePrice: null, discountType: null, discountValue: null });
    changed.push({ before: b, after: { ...b, ...set } });
    return { updateOne: { filter: { _id: b._id }, update: { $set: { ...set, updatedAt: new Date() } } } };
  });
  if (writes.length) await books.bulkWrite(writes);
  return { updated: writes.length, skipped: [], changed };
}

/** Offers past their end date go back to the old price. */
export async function expireOffers(now = new Date()) {
  const { books } = getCollections();
  const rows = await books.find({ 'offer.endsAt': { $lt: now } }).toArray();
  if (rows.length) await books.bulkWrite(rows.map((b) => ({ updateOne: { filter: { _id: b._id, 'offer.endsAt': b.offer.endsAt }, update: { $set: restored(b) } } })));
  return rows.length;
}

let lastSweep = 0;
/** No scheduler is needed: at most once a minute, a request checks for ended offers first. */
export async function sweepOffers(req, res, next) {
  if (Date.now() - lastSweep > 60000) {
    lastSweep = Date.now();
    try { await expireOffers(); } catch (e) { console.error('offer sweep failed', e.message); }
  }
  next();
}

/** Saved sale prices that come from a discount are worked out again, so they follow the current rounding rule. */
export async function refreshDiscountPrices() {
  const { books } = getCollections();
  const rows = await books.find({ discountValue: { $gt: 0 } }, { projection: { sellingPrice: 1, salePrice: 1, discountType: 1, discountValue: 1, purchaseCost: 1 } }).toArray();
  const writes = rows.map((b) => ({ b, price: discountedPrice(b.sellingPrice, b.discountType, b.discountValue) }))
    .filter(({ b, price }) => price !== null && price !== b.salePrice && !belowCost(price, b.purchaseCost))
    .map(({ b, price }) => ({ updateOne: { filter: { _id: b._id, salePrice: b.salePrice }, update: { $set: { salePrice: price } } } }));
  if (writes.length) await books.bulkWrite(writes);
  return writes.length;
}
