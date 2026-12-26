import { getCollections } from '../config/db.js';
import { getWarehouseId } from './warehouseService.js';
import { stockStatus } from '../config/stockStatus.js';
import { comboStock, isCombo } from '../config/combo.js';

export { getWarehouseId };

/** Map<bookIdString, {onHand, reserved, available}> read from the aggregate inventory rows */
export async function stockMap(bookIds, { session } = {}) {
  const warehouseId = await getWarehouseId();
  const { inventory, books } = getCollections();
  // a combo has no stock of its own: its number comes from the items inside it
  const combos = await books.find({ _id: { $in: bookIds }, isPackage: true, 'components.0': { $exists: true } }, { session, projection: { components: 1 } }).toArray();
  const inner = combos.flatMap((c) => c.components.map((x) => x.bookId));
  const rows = await inventory.find({ bookId: { $in: [...bookIds, ...inner] }, warehouseId }, { session }).toArray();
  const map = new Map();
  for (const r of rows) {
    map.set(String(r.bookId), { onHand: r.quantityOnHand, reserved: r.quantityReserved, available: r.quantityOnHand - r.quantityReserved });
  }
  for (const c of combos) map.set(String(c._id), comboStock(c.components, (id) => map.get(String(id))));
  return map;
}
export const stockOf = (map, id) => map.get(String(id)) || { onHand: 0, reserved: 0, available: 0 };

const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Counts for the cards at the top of the inventory screen. Archived items are left out. */
export async function stockSummary() {
  const all = (await getCollections().books.find({ status: { $ne: 'archived' } }, { projection: { reorderLevel: 1, isPackage: 1, components: 1 } }).toArray()).filter((b) => !isCombo(b)); // a combo holds no stock itself
  const map = await stockMap(all.map((b) => b._id));
  const out = { titles: all.length, unitsOnHand: 0, low: 0, out: 0, ok: 0 };
  for (const b of all) {
    const s = stockOf(map, b._id);
    out.unitsOnHand += s.onHand;
    out[stockStatus(s.available, b.reorderLevel)] += 1;
  }
  return out;
}

/** The stock list filtered by status (low / out / ok) and search, with pages. */
export async function stockListFiltered({ q = '', stock = '', page = 1, limit = 20 }) {
  const filter = { status: { $ne: 'archived' } };
  if (q.trim()) { const r = new RegExp(esc(q.trim()), 'i'); filter.$or = [{ title: r }, { sku: r }]; }
  const all = await getCollections().books.find(filter, { projection: { title: 1, sku: 1, reorderLevel: 1, status: 1, isPackage: 1, components: 1 } }).sort({ title: 1 }).toArray();
  const map = await stockMap(all.map((b) => b._id));
  const rows = all.map((b) => ({ ...b, isCombo: isCombo(b), ...stockOf(map, b._id), stockStatus: stockStatus(stockOf(map, b._id).available, b.reorderLevel) }))
    .filter((b) => !stock || b.stockStatus === stock);
  const p = Math.max(1, Number(page) || 1); const l = Math.min(100, Math.max(1, Number(limit) || 20));
  return { items: rows.slice((p - 1) * l, p * l), total: rows.length, page: p, pages: Math.max(1, Math.ceil(rows.length / l)) };
}

export async function lowStock() {
  const all = (await getCollections().books.find({ status: { $ne: 'archived' } }, { projection: { title: 1, sku: 1, reorderLevel: 1, isPackage: 1, components: 1 } }).toArray()).filter((b) => !isCombo(b)); // a combo's items raise their own alert
  const map = await stockMap(all.map((b) => b._id));
  return all
    .map((b) => ({ ...b, ...stockOf(map, b._id) }))
    .filter((b) => b.available <= (b.reorderLevel ?? 0))
    .sort((a, b) => a.available - b.available);
}
