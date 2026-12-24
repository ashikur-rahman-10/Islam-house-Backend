// The last check before money is involved: after line and bill discounts no line may earn less than its cost.
import { AppError } from '../utils/AppError.js';
import { belowCost } from '../utils/priceRules.js';

/** lines: [{ title, lineTotal, cost }] ; orderDiscount is shared over the lines by their value. The cost itself is private and never shown. */
export function assertNotBelowCost(lines, orderDiscount = 0) {
  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  for (const l of lines) {
    const net = l.lineTotal - (subtotal > 0 ? (orderDiscount * l.lineTotal) / subtotal : 0);
    if (belowCost(net, l.cost)) throw new AppError(400, `"${l.title}" would be sold below its cost price. Reduce the discount or raise the price.`);
  }
}
