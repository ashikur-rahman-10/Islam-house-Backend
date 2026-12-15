// Pure discount rules for POS sales (no database, easy to test).
// Prices always come from the server; the client only asks for a discount, and the server decides if it is allowed.
const cents = (n) => Math.round(Number(n || 0) * 100);
const money = (c) => c / 100;
const fail = (status, error) => ({ ok: false, status, error });

/**
 * lines: [{ unitPrice, quantity, discountAmount?, discountPercent? }]   (one kind of discount per line)
 * Bill level: orderDiscount (fixed) OR orderDiscountPercent, applied after line discounts.
 * canApply: may give any discount. canApprove: may exceed maxPercent.
 */
export function resolveDiscounts({ lines, orderDiscount = 0, orderDiscountPercent = 0, canApply, canApprove, maxPercent }) {
  let grossTotal = 0;
  let lineDiscTotal = 0;
  let worstLinePct = 0;
  const out = [];
  for (const l of lines) {
    const gross = cents(l.unitPrice) * l.quantity;
    const amt = cents(l.discountAmount);
    const pct = Number(l.discountPercent || 0);
    if (amt > 0 && pct > 0) return fail(400, 'Use either a fixed amount or a percentage on an item, not both');
    if (!(pct >= 0 && pct <= 100)) return fail(400, 'Discount percentage must be between 0 and 100');
    const disc = pct > 0 ? Math.round((gross * pct) / 100) : amt;
    if (disc > gross) return fail(400, 'An item discount cannot be more than the item total');
    grossTotal += gross;
    lineDiscTotal += disc;
    if (gross > 0) worstLinePct = Math.max(worstLinePct, (disc * 100) / gross);
    out.push({ ...l, discountAmount: money(disc), discountPercent: pct > 0 ? pct : 0 });
  }
  const base = grossTotal - lineDiscTotal;
  const fixed = cents(orderDiscount);
  const orderPct = Number(orderDiscountPercent || 0);
  if (fixed > 0 && orderPct > 0) return fail(400, 'Use either a fixed amount or a percentage for the bill discount, not both');
  if (!(orderPct >= 0 && orderPct <= 100)) return fail(400, 'Discount percentage must be between 0 and 100');
  const orderDisc = orderPct > 0 ? Math.round((base * orderPct) / 100) : fixed;
  if (orderDisc > base) return fail(400, 'The bill discount cannot be more than the bill total');

  const total = lineDiscTotal + orderDisc;
  const effectivePercent = grossTotal > 0 ? (total * 100) / grossTotal : 0;
  if (total === 0) return { ok: true, lines: out, orderDiscount: 0, discountTotal: 0, effectivePercent: 0, needsApproval: false };

  if (!canApply) return fail(403, 'You are not allowed to give discounts');
  const limit = Number(maxPercent ?? 0);
  const over = effectivePercent > limit + 1e-9 || worstLinePct > limit + 1e-9;
  if (over && !canApprove) {
    return fail(403, `This discount is above the ${limit}% limit and needs someone with discount approval permission`);
  }
  return {
    ok: true, lines: out, orderDiscount: money(orderDisc), discountTotal: money(total),
    effectivePercent: Math.round(effectivePercent * 100) / 100, needsApproval: over,
  };
}
