// Combo / package items: ONE selling price, but the stock comes from the items inside.
//   components: [{ bookId, quantity }]   quantity = how many of that item go into ONE package
// A combo has no stock of its own. How many can be sold = the item that runs out first.
// An item marked "package" with NO components is an older-style flag and keeps working as an ordinary item with its own stock.
export const isCombo = (b) => !!b?.isPackage && Array.isArray(b.components) && b.components.length > 0;

/** Stock of a combo, worked out from its items. stockOf(bookId) -> { onHand, available }. */
export function comboStock(components, stockOf) {
  let onHand = Infinity; let available = Infinity;
  for (const c of components) {
    const s = stockOf(c.bookId) || { onHand: 0, available: 0 };
    onHand = Math.min(onHand, Math.floor(Math.max(0, s.onHand) / c.quantity));
    available = Math.min(available, Math.floor(Math.max(0, s.available) / c.quantity));
  }
  if (!Number.isFinite(onHand)) { onHand = 0; available = 0; }
  return { onHand, available, reserved: onHand - available };
}

/** What has to leave stock to sell `qty` packages. */
export const unitsNeeded = (book, qty) => book.components.map((c) => ({ bookId: c.bookId, quantity: c.quantity * qty }));

/** Returns a problem text, or null when the list of items inside a combo is acceptable. docsById: Map(idString -> book doc). */
export function componentsProblem({ selfId, components, docsById }) {
  if (!Array.isArray(components)) return 'Components must be a list';
  if (components.length > 30) return 'A combo can hold at most 30 different items';
  const seen = new Set();
  for (const c of components) {
    const id = String(c.bookId);
    if (!Number.isInteger(c.quantity) || c.quantity < 1 || c.quantity > 1000) return 'Each item inside a combo needs a quantity from 1 to 1000';
    if (seen.has(id)) return 'The same item is listed twice inside the combo. Increase its quantity instead';
    seen.add(id);
    if (selfId && id === String(selfId)) return 'A combo cannot contain itself';
    const d = docsById.get(id);
    if (!d) return 'One of the items inside the combo does not exist';
    if (isCombo(d)) return `"${d.title}" is itself a combo. A combo can only contain ordinary items`;
    if (d.status === 'archived') return `"${d.title}" is archived and cannot be put in a combo`;
  }
  return null;
}
