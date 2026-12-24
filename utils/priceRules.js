// MRP = the printed price (stored as sellingPrice). A discount gives the sale price; nothing may be sold below cost.
export const ROUND_TO = 5; // discounted prices are rounded to the nearest 5 taka (298 -> 300)

/** The sale price after a discount, or null when the discount does not lower the MRP. */
export function discountedPrice(mrp, type, value) {
  if (!(mrp > 0) || !(value > 0)) return null;
  const raw = type === 'percent' ? mrp * (1 - value / 100) : mrp - value;
  if (raw <= 0) return null;
  let price = Math.round(raw / ROUND_TO) * ROUND_TO;
  if (price >= mrp || price <= 0) price = Math.round(raw); // rounding must not cancel the discount
  return price < mrp && price > 0 ? price : null;
}

export const belowCost = (price, cost) => cost > 0 && price != null && price + 0.005 < cost;
