import { ObjectId } from 'mongodb';
import { componentsProblem, isCombo } from '../config/combo.js';
import { getCollections } from '../config/db.js';
import { BOOK_STATUSES, lifecycleChange } from '../config/bookLifecycle.js';
import { AppError } from '../utils/AppError.js';
import { directImageUrl } from '../utils/imageLink.js';
import { belowCost, discountedPrice } from '../utils/priceRules.js';
import { itemCosts } from './costService.js';
import { escapeRegex, slugify, paging } from '../utils/helpers.js';
import { buildSearchKey, buildSearchText, phoneticClauseKey, searchTokens } from '../utils/search.js';
import { nextSequence } from './counterService.js';
import { getSettings } from './settingsService.js';
import { stockMap, stockOf } from './inventoryService.js';

export const effectivePrice = (b) =>
  b.salePrice != null && b.salePrice > 0 && b.salePrice < b.sellingPrice ? b.salePrice : b.sellingPrice;

const stockStatus = (available, reorder = 0) =>
  available <= 0 ? 'out_of_stock' : available <= reorder ? 'low_stock' : 'in_stock';

/** Public shape: NEVER includes purchaseCost or exact stock counts */
// extra fields chosen in Settings (e.g. generic name, warranty): only the ones marked "show on storefront" are public
const publicAttributes = (attrs, catalog) => {
  const out = {};
  for (const f of catalog?.customFields || []) {
    if (f.showOnStorefront && attrs && attrs[f.key] !== undefined && attrs[f.key] !== '') out[f.key] = attrs[f.key];
  }
  return out;
};
// custom text values are searchable too (searching a generic name finds the medicine)
const searchSource = (d) => ({
  title: d.title, titleAlt: d.titleAlt,
  keywords: [d.keywords, ...Object.values(d.attributes || {}).filter((v) => typeof v === 'string')].filter(Boolean).join(' '),
});

export function toPublic(b, stock, catalog) {
  const combo = isCombo(b);
  const available = stock?.available ?? 0;
  return {
    _id: b._id, sku: b.sku, isbn: b.isbn, slug: b.slug, title: b.title, titleAlt: b.titleAlt || '',
    authors: b.authors, translators: b.translators, editors: b.editors, publisher: b.publisher, categories: b.categories,
    attributes: publicAttributes(b.attributes, catalog), description: b.description, language: b.language, edition: b.edition, pages: b.pages, binding: b.binding,
    coverImages: b.coverImages, sellingPrice: b.sellingPrice, salePrice: b.salePrice, price: effectivePrice(b),
    isFeatured: !!b.isFeatured, isPackage: !!b.isPackage, isCombo: combo, stockStatus: stockStatus(available, b.reorderLevel), maxOrderQty: Math.min(available, 20),
  };
}

const lookups = [
  { $lookup: { from: 'authors', localField: 'authorIds', foreignField: '_id', as: 'authors', pipeline: [{ $project: { name: 1 } }] } },
  { $lookup: { from: 'translators', localField: 'translatorIds', foreignField: '_id', as: 'translators', pipeline: [{ $project: { name: 1 } }] } },
  { $lookup: { from: 'editors', localField: 'editorIds', foreignField: '_id', as: 'editors', pipeline: [{ $project: { name: 1 } }] } },
  { $lookup: { from: 'publishers', localField: 'publisherId', foreignField: '_id', as: 'publisher', pipeline: [{ $project: { name: 1 } }] } },
  { $lookup: { from: 'categories', localField: 'categoryIds', foreignField: '_id', as: 'categories', pipeline: [{ $project: { name: 1 } }] } },
  { $addFields: { publisher: { $first: '$publisher' } } },
];

export async function listBooks(q, { staff = false } = {}) {
  const { books } = getCollections();
  const catalog = staff ? null : (await getSettings()).catalog;
  const { page, limit, skip } = paging(q, 20);
  const match = {};
  if (!staff) { match.isPublished = true; match.status = { $nin: ['inactive', 'archived'] }; }
  else if (q.status === 'archived' || q.status === 'inactive' || q.status === 'active') match.status = q.status === 'active' ? { $nin: ['inactive', 'archived'] } : q.status;
  else if (q.status !== 'all') match.status = { $ne: 'archived' }; // archived books stay out of the default staff list
  if (staff && q.published === 'true') match.isPublished = true;
  else if (staff && q.published === 'false') match.isPublished = false;
  // every word must match (any order): the book's title in either language, extra spellings, SKU/ISBN, author or publisher
  const tokens = searchTokens(q.q);
  if (tokens.length) {
    const { authors, publishers } = getCollections();
    match.$and = await Promise.all(tokens.map(async (t) => {
      const rx = new RegExp(escapeRegex(t), 'i');
      const key = phoneticClauseKey(t);                       // Banglish: sound-alike match on the consonant skeleton
      const keyRx = key ? [{ searchKey: new RegExp(escapeRegex(key)) }] : [];
      const [a, p] = await Promise.all([
        authors.find({ $or: [{ searchName: rx }, { name: rx }, ...keyRx] }, { projection: { _id: 1 } }).limit(300).toArray(),
        publishers.find({ $or: [{ searchName: rx }, { name: rx }, ...keyRx] }, { projection: { _id: 1 } }).limit(100).toArray(),
      ]);
      return { $or: [
        { searchText: rx }, { title: rx }, { sku: rx }, { isbn: rx }, ...keyRx,
        ...(a.length ? [{ authorIds: { $in: a.map((x) => x._id) } }] : []),
        ...(p.length ? [{ publisherId: { $in: p.map((x) => x._id) } }] : []),
      ] };
    }));
  }
  if (q.category) match.categoryIds = new ObjectId(q.category);
  if (q.author) match.authorIds = new ObjectId(q.author);
  if (q.publisher) match.publisherId = new ObjectId(q.publisher);
  if (q.language) match.language = q.language;
  if (q.featured === 'true') match.isFeatured = true;
  if (q.package === 'true') match.isPackage = true;
  if (q.new === 'true') match.createdAt = { $gte: new Date(Date.now() - 30 * 86400000) }; // added in the last 30 days
  if (q.offers === 'true') match.salePrice = { $gt: 0 };

  const sorts = {
    newest: { createdAt: -1 }, price_asc: { price: 1 }, price_desc: { price: -1 }, title: { title: 1 },
  };
  const pipeline = [
    { $match: match },
    { $addFields: { price: { $cond: [{ $and: [{ $gt: ['$salePrice', 0] }, { $lt: ['$salePrice', '$sellingPrice'] }] }, '$salePrice', '$sellingPrice'] } } },
  ];
  const range = {};
  if (q.minPrice) range.$gte = Number(q.minPrice);
  if (q.maxPrice) range.$lte = Number(q.maxPrice);
  if (Object.keys(range).length) pipeline.push({ $match: { price: range } });
  if (q.inStock === 'true') {
    pipeline.push(
      { $lookup: { from: 'inventory', localField: '_id', foreignField: 'bookId', as: '_inv' } },
      { $match: { $expr: { $gt: [{ $sum: { $map: { input: '$_inv', as: 'i', in: { $subtract: ['$$i.quantityOnHand', '$$i.quantityReserved'] } } } }, 0] } } },
      { $project: { _inv: 0 } },
    );
  }
  pipeline.push({
    $facet: {
      items: [{ $sort: sorts[q.sort] || sorts.newest }, { $skip: skip }, { $limit: limit }, ...lookups],
      total: [{ $count: 'n' }],
    },
  });
  const [r] = await books.aggregate(pipeline).toArray();
  const total = r.total[0]?.n || 0;
  const map = await stockMap(r.items.map((b) => b._id));
  // staff see the names of the items inside a combo (to edit it); customers see them on the item page
  const innerIds = staff ? r.items.filter(isCombo).flatMap((b) => b.components.map((c) => c.bookId)) : [];
  const innerTitle = new Map((innerIds.length ? await books.find({ _id: { $in: innerIds } }, { projection: { title: 1 } }).toArray() : []).map((d) => [String(d._id), d.title]));
  const items = r.items.map((b) => {
    const st = stockOf(map, b._id);
    if (!staff) return toPublic(b, st, catalog);
    return { ...b, ...(isCombo(b) && { components: b.components.map((c) => ({ bookId: c.bookId, quantity: c.quantity, title: innerTitle.get(String(c.bookId)) || '' })) }), isCombo: isCombo(b), onHand: st.onHand, reserved: st.reserved, available: st.available, price: effectivePrice(b) };
  });
  return { items, total, page, pages: Math.ceil(total / limit) };
}

export async function getBySlug(slug) {
  const [b] = await getCollections().books.aggregate([{ $match: { slug, isPublished: true, status: { $nin: ['inactive', 'archived'] } } }, ...lookups]).toArray();
  if (!b) throw new AppError(404, 'Item not found');
  const pub = toPublic(b, stockOf(await stockMap([b._id]), b._id), (await getSettings()).catalog);
  if (isCombo(b)) { // what is inside the package, for the customer
    const inner = await getCollections().books.find({ _id: { $in: b.components.map((c) => c.bookId) } }, { projection: { title: 1, slug: 1 } }).toArray();
    const byId = new Map(inner.map((d) => [String(d._id), d]));
    pub.includes = b.components.map((c) => ({ title: byId.get(String(c.bookId))?.title || '', slug: byId.get(String(c.bookId))?.slug || '', quantity: c.quantity }));
  }
  return pub;
}

/** POS barcode/SKU/ISBN lookup. Returns price + availability, never cost. */
export async function lookupByCode(code) {
  const { books } = getCollections();
  const b = await books.findOne({ $or: [{ sku: code }, { isbn: code }] });
  if (!b) throw new AppError(404, 'No item with this barcode / SKU / code');
  const st = stockOf(await stockMap([b._id]), b._id);
  return { _id: b._id, sku: b.sku, isbn: b.isbn, title: b.title, price: effectivePrice(b), sellingPrice: b.sellingPrice, available: st.available };
}

export async function bestsellers(limit = 12) {
  const { sales, books } = getCollections();
  const catalog = (await getSettings()).catalog;
  const since = new Date(Date.now() - 90 * 86400000);
  const top = await sales.aggregate([
    { $match: { finalizedAt: { $gte: since } } }, { $unwind: '$items' },
    { $group: { _id: '$items.bookId', qty: { $sum: '$items.quantity' } } },
    { $sort: { qty: -1 } }, { $limit: limit },
  ]).toArray();
  if (!top.length) return [];
  const docs = await books.aggregate([{ $match: { _id: { $in: top.map((t) => t._id) }, isPublished: true } }, ...lookups]).toArray();
  const map = await stockMap(docs.map((d) => d._id));
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return top.map((t) => byId.get(String(t._id))).filter(Boolean).map((d) => toPublic(d, stockOf(map, d._id), catalog));
}

async function assertRefs(data) {
  const c = getCollections();
  const checks = [
    ['authors', data.authorIds], ['translators', data.translatorIds], ['editors', data.editorIds],
    ['categories', data.categoryIds], ['publishers', data.publisherId ? [data.publisherId] : []],
  ];
  for (const [col, ids] of checks) {
    if (ids?.length && (await c[col].countDocuments({ _id: { $in: ids } })) !== new Set(ids.map(String)).size) {
      throw new AppError(400, `Unknown ${col} reference`);
    }
  }
}

/** Checks the items inside a combo and returns them in their stored form. */
async function normalizeComponents(components, selfId) {
  if (!components?.length) return [];
  const docs = await getCollections().books.find({ _id: { $in: components.map((c) => c.bookId) } }, { projection: { title: 1, isPackage: 1, components: 1, status: 1 } }).toArray();
  const problem = componentsProblem({ selfId, components, docsById: new Map(docs.map((d) => [String(d._id), d])) });
  if (problem) throw new AppError(400, problem);
  return components.map((c) => ({ bookId: c.bookId, quantity: c.quantity }));
}

/** MRP, sale price and wholesale price against each other and against the cost. */
export function checkPrices(b, cost) {
  if (b.salePrice != null && b.salePrice >= b.sellingPrice) throw new AppError(400, 'Sale price must be lower than the MRP');
  if (belowCost(b.sellingPrice, cost)) throw new AppError(400, 'The MRP is below the cost price');
  if (belowCost(b.salePrice, cost)) throw new AppError(400, 'The sale price is below the cost price. Reduce the discount.');
  if (belowCost(b.wholesalePrice, cost)) throw new AppError(400, 'The wholesale price is below the cost price');
}

/** The stored shape of an item (used by the single entry form and the Excel import). */
export function buildBookDoc(data, sku, components = []) {
  const now = new Date();
  return {
    sku, ...(data.isbn ? { isbn: data.isbn } : {}),
    slug: `${slugify(data.titleAlt || data.title)}-${sku.toLowerCase()}`,
    title: data.title, titleAlt: data.titleAlt || '', keywords: data.keywords || '',
    attributes: data.attributes || {}, searchText: buildSearchText(searchSource(data)), searchKey: buildSearchKey(searchSource(data)), authorIds: data.authorIds || [], translatorIds: data.translatorIds || [], editorIds: data.editorIds || [],
    publisherId: data.publisherId || null, categoryIds: data.categoryIds || [],
    description: data.description || '', language: data.language || 'bn', edition: data.edition || '',
    pages: data.pages ?? null, binding: data.binding || 'paperback', coverImages: (data.coverImages || []).map(directImageUrl),
    purchaseCost: data.purchaseCost ?? 0, sellingPrice: data.sellingPrice, salePrice: data.discountValue > 0 ? discountedPrice(data.sellingPrice, data.discountType, data.discountValue) : data.salePrice ?? null,
    discountType: data.discountValue > 0 ? data.discountType : null, discountValue: data.discountValue > 0 ? data.discountValue : null, offer: null, wholesalePrice: data.wholesalePrice ?? null,
    status: 'active', reorderLevel: data.reorderLevel ?? 10, isPublished: data.isPublished ?? true, isFeatured: data.isFeatured ?? false, isPackage: data.isPackage ?? false, components,
    createdAt: now, updatedAt: now,
  };
}

export async function createBook(data) {
  const { books } = getCollections();
  await assertRefs(data);
  const components = data.isPackage ? await normalizeComponents(data.components, null) : [];
  const sku = data.sku || `IB-${String(await nextSequence('sku')).padStart(6, '0')}`;
  const doc = buildBookDoc(data, sku, components);
  checkPrices(doc, doc.purchaseCost);
  const { insertedId } = await books.insertOne(doc);
  return { ...doc, _id: insertedId };
}

export async function updateBook(id, patch) {
  const { books } = getCollections();
  const before = await books.findOne({ _id: id });
  if (!before) throw new AppError(404, 'Item not found');
  await assertRefs(patch);
  const set = { ...patch, updatedAt: new Date() };
  if (set.coverImages) set.coverImages = set.coverImages.map(directImageUrl);
  // items inside a combo: only a package can have them, and a combo cannot sit inside another combo
  if ('components' in patch || patch.isPackage === false) {
    const becomesPackage = ('isPackage' in patch ? patch.isPackage : before.isPackage);
    set.components = becomesPackage ? await normalizeComponents(patch.components ?? before.components ?? [], id) : [];
    if (set.components.length && (await books.findOne({ 'components.bookId': id }, { projection: { _id: 1 } }))) throw new AppError(400, 'This item is already inside another combo, so it cannot become a combo itself');
  }
  if ('title' in patch || 'titleAlt' in patch || 'keywords' in patch || 'attributes' in patch) {
    const merged = { title: patch.title ?? before.title, titleAlt: 'titleAlt' in patch ? patch.titleAlt : before.titleAlt, keywords: 'keywords' in patch ? patch.keywords : before.keywords };
    merged.attributes = 'attributes' in patch ? patch.attributes : before.attributes;
    set.searchText = buildSearchText(searchSource(merged));
    set.searchKey = buildSearchKey(searchSource(merged));
  }
  const next = { ...before, ...set };
  // a discount decides the sale price, also when only the MRP changes
  if (next.discountValue > 0) set.salePrice = next.salePrice = discountedPrice(next.sellingPrice, next.discountType, next.discountValue);
  else if ('discountValue' in set) Object.assign(set, { discountType: null, discountValue: null });
  // changing the price by hand ends the running offer
  if (before.offer && (next.salePrice ?? null) !== (before.salePrice ?? null)) set.offer = null;
  // only check against cost when a price or the cost is being changed, so other edits are never blocked
  const priceChanged = ['sellingPrice', 'salePrice', 'wholesalePrice', 'purchaseCost'].some((k) => (next[k] ?? null) !== (before[k] ?? null));
  if (priceChanged) checkPrices(next, (await itemCosts([next])).get(String(id)) ?? next.purchaseCost);
  const unset = {};
  if ('isbn' in set && !set.isbn) { delete set.isbn; unset.isbn = ''; }
  await books.updateOne({ _id: id }, { $set: set, ...(Object.keys(unset).length && { $unset: unset }) });
  const after = await books.findOne({ _id: id });
  return { before, after };
}

// Lifecycle: active <-> inactive <-> archived. Nothing is ever deleted, so old invoices, batches and reports keep their references.
export { BOOK_STATUSES };
export async function setBookStatus(id, status) {
  if (!BOOK_STATUSES.includes(status)) throw new AppError(400, 'Invalid status');
  const { books } = getCollections();
  const before = await books.findOne({ _id: id });
  if (!before) throw new AppError(404, 'Item not found');
  const change = lifecycleChange(before, status);
  if (!change) return { before, after: before, unchanged: true };
  await books.updateOne({ _id: id }, { $set: change.set, ...(Object.keys(change.unset).length && { $unset: change.unset }) });
  return { before, after: await books.findOne({ _id: id }) };
}

/** ids = comma separated. Only what is needed to refresh a cart. */
export async function currentPrices(ids, { staff = false } = {}) {
  const list = [...new Set(ids.split(',').filter((x) => /^[a-f0-9]{24}$/i.test(x)))].slice(0, 100);
  if (!list.length) return { items: [] };
  const rows = await getCollections().books.find({ _id: { $in: list.map((x) => new ObjectId(x)) }, ...(!staff && { isPublished: true, status: { $nin: ['archived', 'inactive'] } }) }, { projection: { sellingPrice: 1, salePrice: 1, wholesalePrice: 1 } }).toArray();
  return { items: rows.map((b) => ({ _id: b._id, sellingPrice: b.sellingPrice, price: effectivePrice(b) })) };
}
