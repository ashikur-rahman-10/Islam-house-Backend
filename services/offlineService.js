// Offline POS support: the counter PC keeps a copy of items and customers, and sends the bills it made without internet later.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getCollections } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { isCombo } from '../config/combo.js';
import { stockMap, stockOf } from './inventoryService.js';
import { itemCosts } from './costService.js';
import { getSettings } from './settingsService.js';
import { createCustomer } from './customerService.js';

const DAY = 86400000;
const MAX_AGE = 60 * DAY; // an offline bill / a downloaded price older than this is not trusted

// ---- price proof --------------------------------------------------------------------------------
// The server signs the price it gave to the counter PC. When an offline bill comes back with that signature,
// the invoice is made at the price on the printed receipt even if the price was changed in between.
// A price typed or altered on the PC has no valid signature and is ignored.
const secret = () => process.env.EMPLOYEE_JWT_SECRET || process.env.FIREBASE_PRIVATE_KEY || '';
const mac = (bookId, mrp, wholesale, at) => createHmac('sha256', secret()).update(`pos-price|${bookId}|${mrp}|${wholesale ?? ''}|${at}`).digest('base64url');

export const signPrice = (bookId, mrp, wholesale, at = Date.now()) => (secret() ? `${at}.${mac(String(bookId), mrp, wholesale, at)}` : '');

/** The signed prices if the proof is genuine and was issued before (and not too long before) the sale; otherwise null. */
export function readPriceProof(bookId, proof, soldAt = new Date()) {
  if (!proof?.token || !secret()) return null;
  const [at, sig] = String(proof.token).split('.');
  const issued = Number(at);
  if (!Number.isFinite(issued) || !sig) return null;
  const expected = Buffer.from(mac(String(bookId), proof.mrp, proof.wholesale, issued));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const sold = new Date(soldAt).getTime();
  if (sold - issued > MAX_AGE || issued - sold > DAY) return null;
  return { mrp: proof.mrp, wholesale: proof.wholesale ?? null };
}

/** The time printed on the receipt. A badly set PC clock (future / months old) falls back to the time of sync. */
export function saleTime(soldAt, now = new Date()) {
  const t = new Date(soldAt);
  return t.getTime() <= now.getTime() + 10 * 60000 && now.getTime() - t.getTime() <= MAX_AGE ? t : now;
}

/** A customer added at the counter while offline: created once, even if several bills use them. */
export async function offlineCustomer(user, input, { session } = {}) {
  const { customers } = getCollections();
  const offlineKey = `${user._id}:${input.key}`;
  const found = await customers.findOne({ offlineKey }, { session });
  if (found) return found;
  const made = await createCustomer({ name: input.name, phone: input.phone, address: input.address }, { session });
  await customers.updateOne({ _id: made._id }, { $set: { offlineKey } }, { session });
  return made;
}

// ---- the copy kept on the counter PC (downloaded in pages) ---------------------------------------
const page = (q, max) => ({ limit: Math.min(max, Math.max(1, Number(q.limit) || max)), after: q.after || null });
const afterId = (after) => (after ? { _id: { $gt: after } } : {});

export async function offlineBooks(q, user) {
  const { books, authors, publishers } = getCollections();
  const { limit, after } = page(q, 1000);
  const rows = await books.find({ status: { $nin: ['inactive', 'archived'] }, ...afterId(after) }).sort({ _id: 1 }).limit(limit).toArray();
  const ids = (list) => [...new Set(list.filter(Boolean).map(String))];
  const pick = async (col, wanted) => {
    if (!wanted.length) return new Map();
    const docs = await col.find({}, { projection: { name: 1, searchName: 1, searchKey: 1 } }).toArray();
    return new Map(docs.map((d) => [String(d._id), d]));
  };
  const [authorBy, publisherBy, stock, costs] = await Promise.all([
    pick(authors, ids(rows.flatMap((b) => b.authorIds || []))),
    pick(publishers, ids(rows.map((b) => b.publisherId))),
    stockMap(rows.map((b) => b._id)),
    hasPermission(user, P.PROFIT_VIEW) ? itemCosts(rows) : Promise.resolve(new Map()),
  ]);
  const wholesaleAllowed = hasPermission(user, P.PRICING_WHOLESALE);
  const at = Date.now();
  const items = rows.map((b) => {
    const people = [...(b.authorIds || []).map((id) => authorBy.get(String(id))), publisherBy.get(String(b.publisherId))].filter(Boolean);
    const wholesale = wholesaleAllowed ? b.wholesalePrice ?? null : null;
    return {
      _id: b._id, sku: b.sku || '', isbn: b.isbn || '', title: b.title, sellingPrice: b.sellingPrice, wholesalePrice: wholesale,
      searchText: [b.searchText, b.title, b.sku, b.isbn, ...people.flatMap((p) => [p.searchName, p.name])].filter(Boolean).join(' '),
      searchKey: [b.searchKey, ...people.map((p) => p.searchKey)].filter(Boolean).join(' '),
      available: stockOf(stock, b._id).available,
      ...(isCombo(b) && { components: b.components.map((c) => ({ bookId: c.bookId, quantity: c.quantity })) }),
      ...(costs.get(String(b._id)) > 0 && { costPrice: costs.get(String(b._id)) }),
      priceProof: { mrp: b.sellingPrice, wholesale, token: signPrice(b._id, b.sellingPrice, wholesale, at) },
    };
  });
  return { items, next: rows.length === limit ? rows[rows.length - 1]._id : null };
}

export async function offlineCustomers(q) {
  const { limit, after } = page(q, 2000);
  const rows = await getCollections().customers
    .find({ status: { $ne: 'disabled' }, ...afterId(after) }, { projection: { name: 1, phone: 1, phoneNormalized: 1, addresses: 1 } })
    .sort({ _id: 1 }).limit(limit).toArray();
  return { items: rows, next: rows.length === limit ? rows[rows.length - 1]._id : null };
}

export async function offlineConfig() {
  const s = await getSettings();
  return { maxDiscountPercent: s.pos?.maxDiscountPercent ?? 10 };
}
