// MRP = the selling price set on the book. It is saved on the invoice line so later price changes never touch old invoices.
// Lines that already have it keep it. Others get the book's price (only possible for invoices made before MRP was saved).
export function fillMrp(items, priceByBookId) {
  const changes = [];
  const filled = items.map((i, index) => {
    if (i.mrpSnapshot !== undefined && i.mrpSnapshot !== null) return i;
    const price = priceByBookId.get(String(i.bookId));
    if (price === undefined || price === null) return i;
    changes.push({ index, mrp: price });
    return { ...i, mrpSnapshot: price };
  });
  return { items: filled, changes };
}
