// Read-only consistency rules for money. Pure functions: give them a stored invoice/order (and its payments and returns)
// and they list every number that does not add up. They never change data.
import { toCents } from './financeMath.js';

const c = (n) => toCents(n || 0);
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const issue = (code, message, expected, actual) => ({ code, message, expected, actual });

export function auditSale(sale, { payments = [], returns = [] } = {}) {
  const out = [];
  const items = sale.items || [];
  const gross = sum(items, (i) => c(i.unitPrice) * i.quantity);
  const lineNet = sum(items, (i) => c(i.lineTotal));
  const lineDisc = sum(items, (i) => c(i.discountAmount));

  // an opening due moved from the old software has no items on purpose: only its money fields are checked
  const opening = sale.saleChannel === 'opening';
  const cancelledOpening = opening && sale.status === 'cancelled';
  if (!opening) {
    if (gross !== c(sale.subtotal)) out.push(issue('SUBTOTAL', 'Subtotal is not the sum of price x quantity', gross / 100, sale.subtotal));
    if (lineDisc !== c(sale.discountTotal)) out.push(issue('DISCOUNT_TOTAL', 'Discount total is not the sum of the line discounts', lineDisc / 100, sale.discountTotal));
    if (lineNet !== c(sale.subtotal) - c(sale.discountTotal)) out.push(issue('LINE_TOTALS', 'Line totals do not add up to subtotal minus discounts', (c(sale.subtotal) - c(sale.discountTotal)) / 100, lineNet / 100));
    const grand = c(sale.subtotal) - c(sale.discountTotal) + c(sale.shippingFee);
    if (grand !== c(sale.grandTotal)) out.push(issue('GRAND_TOTAL', 'Grand total is not subtotal - discounts + shipping', grand / 100, sale.grandTotal));
  }
  const dueExpected = Math.max(0, c(sale.grandTotal) - c(sale.returnedAmount) - (c(sale.paidAmount) - c(sale.refundedAmount)));
  if (!cancelledOpening && dueExpected !== c(sale.dueAmount)) out.push(issue('DUE', 'Due is not total - returns - (paid - refunded)', dueExpected / 100, sale.dueAmount));
  const statusExpected = c(sale.dueAmount) <= 0 ? 'paid' : c(sale.paidAmount) > 0 ? 'partial' : 'unpaid';
  if (!cancelledOpening && sale.paymentStatus !== statusExpected) out.push(issue('PAYMENT_STATUS', 'Payment status does not match paid/due', statusExpected, sale.paymentStatus));
  if (c(sale.paidAmount) < 0 || c(sale.dueAmount) < 0 || c(sale.grandTotal) < 0) out.push(issue('NEGATIVE', 'A money field is negative', '>= 0', `${sale.paidAmount}/${sale.dueAmount}/${sale.grandTotal}`));

  // payments and returns, as recorded one by one
  const verified = payments.filter((p) => p.verificationStatus === 'verified');
  const collected = sum(verified.filter((p) => p.paymentType === 'collection'), (p) => c(p.amount));
  const reversed = sum(verified.filter((p) => p.paymentType === 'reversal'), (p) => c(p.amount));
  const refunded = sum(verified.filter((p) => p.paymentType === 'refund'), (p) => c(p.amount));
  if (collected - reversed !== c(sale.paidAmount)) out.push(issue('PAID_VS_PAYMENTS', 'Paid amount does not match the verified payment records', (collected - reversed) / 100, sale.paidAmount));
  if (refunded !== c(sale.refundedAmount)) out.push(issue('REFUNDED_VS_PAYMENTS', 'Refunded amount does not match the refund records', refunded / 100, sale.refundedAmount));
  const returned = sum(returns.filter((r) => r.status === 'approved'), (r) => c(r.totalRefund));
  if (returned !== c(sale.returnedAmount)) out.push(issue('RETURNED_VS_RETURNS', 'Returned amount does not match the approved returns', returned / 100, sale.returnedAmount));
  return out;
}

export function auditOrder(order) {
  const out = [];
  const items = order.items || [];
  const gross = sum(items, (i) => c(i.unitPrice) * i.quantity);
  const lineNet = sum(items, (i) => c(i.lineTotal));
  const grand = c(order.subtotal) - c(order.discountTotal) + c(order.shippingFee);
  if (gross !== c(order.subtotal)) out.push(issue('SUBTOTAL', 'Subtotal is not the sum of price x quantity', gross / 100, order.subtotal));
  if (lineNet !== c(order.subtotal) - c(order.discountTotal)) out.push(issue('LINE_TOTALS', 'Line totals do not add up', (c(order.subtotal) - c(order.discountTotal)) / 100, lineNet / 100));
  if (grand !== c(order.grandTotal)) out.push(issue('GRAND_TOTAL', 'Grand total is not subtotal - discounts + shipping', grand / 100, order.grandTotal));
  if (c(order.paidAmount) > c(order.grandTotal)) out.push(issue('OVERPAID', 'Paid is more than the order total', order.grandTotal, order.paidAmount));
  return out;
}

// informational only: not an error, but easy to misread on screen
export function notesForSale(sale) {
  const n = [];
  if (c(sale.returnedAmount) >= c(sale.grandTotal) && c(sale.grandTotal) > 0 && c(sale.paidAmount) - c(sale.refundedAmount) <= 0) {
    n.push('Fully returned and nothing paid: the screen shows "paid" because nothing is due');
  }
  return n;
}
