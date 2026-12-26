// MRP = the printed price (stored as sellingPrice). A discount gives the sale price; nothing may be sold below cost.
/**
 * A price after a discount: whole taka, and lifted to the next 5 only when it is 1-2 taka short of it
 * (298 -> 300, 303 -> 305, but 302 stays 302). full = the price before the discount.
 */
export function roundDiscounted(full, raw) {
  if (raw <= 0 || raw >= full) return Math.min(raw, full);
  const whole = Math.round(raw);
  const up = Math.ceil(whole / 5) * 5;
  if (up - whole <= 2 && up < full) return up;
  return whole < full ? whole : raw;
}

/** The sale price after a discount, or null when the discount does not lower the MRP. */
export function discountedPrice(mrp, type, value) {
  if (!(mrp > 0) || !(value > 0)) return null;
  const price = roundDiscounted(mrp, type === 'percent' ? mrp * (1 - value / 100) : mrp - value);
  return price > 0 && price < mrp ? price : null;
}

export const belowCost = (price, cost) => cost > 0 && price != null && price + 0.005 < cost;
