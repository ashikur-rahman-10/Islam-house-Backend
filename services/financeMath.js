// Pure money/stock math. No database access, so it can be unit-tested.
// All calculations run in integer cents (paisa) to avoid floating point drift.
import { AppError } from '../utils/AppError.js';

export const toCents = (n) => Math.round(Number(n) * 100);
export const fromCents = (c) => c / 100;
export const round2 = (n) => fromCents(toCents(n));

const bad = (msg) => new AppError(400, msg);

/**
 * lines: [{ bookId, quantity, unitPrice, discountAmount?, unitCost?, ...extra }]
 * orderDiscount is spread across lines in proportion to each line's net value, so a
 * return can later refund exactly what the customer paid for that line.
 */
export function computeSaleTotals({ lines, orderDiscount = 0, shippingFee = 0 }) {
  if (!lines?.length) throw bad('At least one item is required');
  const items = lines.map((l) => {
    if (!Number.isInteger(l.quantity) || l.quantity < 1) throw bad('Quantity must be a whole number of 1 or more');
    const gross = toCents(l.unitPrice) * l.quantity;
    const disc = toCents(l.discountAmount || 0);
    if (disc < 0 || disc > gross) throw bad('Line discount cannot exceed the line price');
    return { ...l, _gross: gross, _disc: disc, _net: gross - disc };
  });

  const totalNet = items.reduce((s, i) => s + i._net, 0);
  const extra = toCents(orderDiscount);
  if (extra < 0 || extra > totalNet) throw bad('Discount cannot exceed the sale total');

  if (extra > 0 && totalNet > 0) {
    // whole taka stays whole: a bill discount is shared in taka (not paisa) when the amounts have no paisa
    const step = extra % 100 === 0 && items.every((i) => i._net % 100 === 0) ? 100 : 1;
    let allocated = 0;
    items.forEach((i) => { i._share = Math.floor((extra * i._net) / totalNet / step) * step; allocated += i._share; });
    let rem = extra - allocated;
    for (const i of items) {
      if (rem <= 0) break;
      const room = i._net - i._share;
      const add = Math.min(room, rem, step);
      i._share += add; rem -= add;
    }
  }

  const out = items.map((i) => {
    const share = i._share || 0;
    const discountCents = i._disc + share;
    const { _gross, _disc, _net, _share, ...rest } = i;
    return {
      ...rest,
      discountAmount: fromCents(discountCents),
      billShare: fromCents(share), // this line's part of the bill discount (included in discountAmount)
      lineTotal: fromCents(_gross - discountCents),
      costTotal: i.costTotal !== undefined ? round2(i.costTotal) : round2(l_cost(i) * i.quantity),
    };
  });

  const subtotal = items.reduce((s, i) => s + i._gross, 0);
  const discountTotal = items.reduce((s, i) => s + i._disc + (i._share || 0), 0);
  const ship = toCents(shippingFee);
  if (ship < 0) throw bad('Shipping fee cannot be negative');
  return {
    items: out,
    subtotal: fromCents(subtotal),
    discountTotal: fromCents(discountTotal),
    shippingFee: fromCents(ship),
    taxAmount: 0,
    grandTotal: fromCents(subtotal - discountTotal + ship),
  };
}
const l_cost = (i) => Number(i.unitCost || 0);

/** Outstanding due = billed - returned goods - (collected - refunded), never below zero */
export function computeDue({ grandTotal, returnedAmount = 0, paidAmount = 0, refundedAmount = 0 }) {
  const owes = toCents(grandTotal) - toCents(returnedAmount) - (toCents(paidAmount) - toCents(refundedAmount));
  return fromCents(Math.max(0, owes));
}

/**
 * Policy: a return first reduces what the customer still owes; only the excess
 * (money the customer has actually paid) is refunded.
 */
export function computeReturnSettlement({ grandTotal, returnedAmount = 0, paidAmount = 0, refundedAmount = 0, returnValue }) {
  const owes = toCents(grandTotal) - (toCents(returnedAmount) + toCents(returnValue))
    - (toCents(paidAmount) - toCents(refundedAmount));
  return {
    refund: fromCents(Math.max(0, -owes)),
    newDue: fromCents(Math.max(0, owes)),
    newReturned: fromCents(toCents(returnedAmount) + toCents(returnValue)),
  };
}

/** Refund value for returning `qty` units of a line; the last unit absorbs rounding cents */
export function lineRefund({ lineTotal, qtySold, alreadyReturnedQty, alreadyRefunded, qty }) {
  if (alreadyReturnedQty + qty > qtySold) throw bad('Return quantity exceeds quantity sold');
  if (alreadyReturnedQty + qty === qtySold) return fromCents(toCents(lineTotal) - toCents(alreadyRefunded));
  const total = toCents(lineTotal);
  const step = total % 100 === 0 ? 100 : 1; // refunds of whole-taka lines are whole taka too
  return fromCents(Math.round((total * qty) / qtySold / step) * step);
}

/** Weighted-average purchase cost after receiving stock */
export function weightedAverageCost({ onHand, oldCost, qty, unitCost }) {
  if (onHand <= 0) return round2(unitCost);
  return round2((onHand * oldCost + qty * unitCost) / (onHand + qty));
}

/** Spreads additional purchase cost (freight etc.) across lines by value; returns landed unit costs */
export function landedUnitCosts(items, additionalCost = 0) {
  const sub = items.reduce((s, i) => s + toCents(i.unitCost) * i.quantity, 0);
  const extra = toCents(additionalCost);
  return items.map((i) => {
    const line = toCents(i.unitCost) * i.quantity;
    const share = sub > 0 ? (extra * line) / sub : 0;
    return fromCents(Math.round((line + share) / i.quantity));
  });
}

/** Maps a payment-status label from amounts */
export const paymentStatusOf = ({ dueAmount, paidAmount }) =>
  dueAmount <= 0 ? 'paid' : paidAmount > 0 ? 'partial' : 'unpaid';
