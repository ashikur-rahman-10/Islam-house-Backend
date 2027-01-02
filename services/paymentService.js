import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { nextNumber } from './counterService.js';
import { resolveAccount, recordMoney } from './accountService.js';
import { logAudit } from './auditService.js';
import { round2 } from './financeMath.js';

const roundExpr = (e) => ({ $round: [e, 2] });
const dueExpr = roundExpr({ $max: [0, { $subtract: [{ $subtract: ['$grandTotal', '$returnedAmount'] }, { $subtract: ['$paidAmount', '$refundedAmount'] }] }] });

/**
 * Atomically changes a sale's financial counters and recomputes due/status in the same
 * update. `guard` makes the update conditional so overpayment and over-refund are
 * impossible even under concurrent requests.
 */
export async function applySaleDelta(saleId, { paid = 0, refunded = 0, returned = 0 }, { session, guard = {} } = {}) {
  const { sales } = getCollections();
  const res = await sales.findOneAndUpdate(
    { _id: saleId, ...guard },
    [
      { $set: {
        paidAmount: roundExpr({ $add: ['$paidAmount', paid] }),
        refundedAmount: roundExpr({ $add: ['$refundedAmount', refunded] }),
        returnedAmount: roundExpr({ $add: ['$returnedAmount', returned] }),
        updatedAt: '$$NOW',
      } },
      { $set: { dueAmount: dueExpr } },
      { $set: { paymentStatus: { $cond: [{ $lte: ['$dueAmount', 0] }, 'paid', { $cond: [{ $gt: ['$paidAmount', 0] }, 'partial', 'unpaid'] }] } } },
    ],
    { returnDocument: 'after', session },
  );
  return res;
}

async function applyOrderPaid(orderId, delta, session) {
  if (!orderId) return;
  await getCollections().orders.updateOne({ _id: orderId }, [
    { $set: { paidAmount: roundExpr({ $add: [{ $ifNull: ['$paidAmount', 0] }, delta] }), updatedAt: '$$NOW' } },
    { $set: { paymentStatus: { $cond: [{ $gte: ['$paidAmount', '$grandTotal'] }, 'paid', { $cond: [{ $gt: ['$paidAmount', 0] }, 'partial', 'unpaid'] }] } } },
  ], { session });
}

/** Marks a pending/new payment as counted: sale/order totals + cash movement */
async function applyVerified(payment, userId, session, date) {
  if (payment.invoiceId) {
    const updated = await applySaleDelta(payment.invoiceId, { paid: payment.amount },
      { session, guard: { dueAmount: { $gte: payment.amount } } });
    if (!updated) throw new AppError(409, 'Payment is more than the amount still due on this invoice');
  }
  await applyOrderPaid(payment.orderId, payment.amount, session);
  await recordMoney({
    accountId: payment.accountId, direction: 'in', amount: payment.amount,
    transactionType: payment.orderId && !payment.invoiceId ? 'order_payment' : 'sale_collection',
    referenceType: 'payment', referenceId: payment._id, userId, session, date,
  });
}

/**
 * Records a customer payment. Cash by authorised staff is verified at once; bank/mobile
 * payments need a transaction reference and are verified only if `canVerify`, otherwise
 * they stay "pending" and do not count toward collections or the invoice until verified.
 */
export async function recordPayment({
  invoice = null, order = null, customerId = null, method, amount, transactionReference = '', dueCollection = false,
  accountId = null, user, canVerify, idempotencyKey, session, receivedAt = null,
}) {
  amount = round2(amount);
  if (!(amount > 0)) throw new AppError(400, 'Payment amount must be greater than zero');
  if (method !== 'cash' && !String(transactionReference).trim()) {
    throw new AppError(400, 'A transaction reference is required for non-cash payments');
  }
  if (invoice && amount > invoice.dueAmount) throw new AppError(400, 'Payment is more than the amount due');

  const account = await resolveAccount(method, accountId, { session });
  const verified = method === 'cash' || canVerify;
  const { number } = await nextNumber('payment', 'PAY', { session });
  const now = new Date();
  const doc = {
    paymentNumber: number, invoiceId: invoice?._id ?? null, orderId: order?._id ?? invoice?.orderId ?? null,
    customerId: customerId ?? invoice?.customerId ?? order?.customerId ?? null,
    paymentType: 'collection', method, amount, accountId: account._id, ...(dueCollection && { dueCollection: true }),
    transactionReference: String(transactionReference).trim(),
    verificationStatus: verified ? 'verified' : 'pending',
    collectedBy: user._id, receivedAt: receivedAt ?? now, createdAt: now,
    ...(idempotencyKey && { idempotencyKey }),
  };
  const { insertedId } = await getCollections().payments.insertOne(doc, { session });
  doc._id = insertedId;
  // an offline bill's cash belongs to the day it was taken, not the day it reached the server
  if (verified) await applyVerified(doc, user._id, session, receivedAt ?? undefined);
  return doc;
}

/** Accountant/Admin confirms (or rejects) a pending bank/mobile payment */
export async function verifyPayment({ paymentId, status, user, reason = '', session }) {
  const { payments } = getCollections();
  const payment = await payments.findOneAndUpdate(
    { _id: paymentId, verificationStatus: 'pending', paymentType: 'collection' },
    { $set: { verificationStatus: status, verifiedBy: user._id, verifiedAt: new Date() } },
    { returnDocument: 'after', session },
  );
  if (!payment) throw new AppError(409, 'Payment not found or already processed');
  if (status === 'verified') await applyVerified(payment, user._id, session);
  await logAudit({
    actorId: user._id, action: `payment.${status}`, entityType: 'payment', entityId: paymentId,
    before: { verificationStatus: 'pending' }, after: { verificationStatus: status, amount: payment.amount }, reason,
  }, { session });
  return payment;
}

/** Verified payments are never edited or deleted - a wrong one is cancelled by a reversal record */
export async function reversePayment({ paymentId, reason, user, session }) {
  const { payments } = getCollections();
  const orig = await payments.findOneAndUpdate(
    { _id: paymentId, paymentType: 'collection', verificationStatus: 'verified', isReversed: { $ne: true } },
    { $set: { isReversed: true } },
    { returnDocument: 'after', session },
  );
  if (!orig) throw new AppError(409, 'Only a verified, not-yet-reversed collection can be reversed');

  if (orig.invoiceId) {
    const ok = await applySaleDelta(orig.invoiceId, { paid: -orig.amount }, { session, guard: { $expr: { $gte: [{ $subtract: ['$paidAmount', '$refundedAmount'] }, orig.amount] } } });
    if (!ok) throw new AppError(409, 'Cannot reverse: invoice paid total is lower than this payment (refunds exist)');
  }
  await applyOrderPaid(orig.orderId, -orig.amount, session);

  const { number } = await nextNumber('payment', 'PAY', { session });
  const now = new Date();
  const rev = {
    paymentNumber: number, invoiceId: orig.invoiceId, orderId: orig.orderId, customerId: orig.customerId,
    paymentType: 'reversal', method: orig.method, amount: orig.amount, accountId: orig.accountId,
    transactionReference: orig.transactionReference, verificationStatus: 'verified',
    reversesPaymentId: orig._id, reason, collectedBy: user._id, receivedAt: now, createdAt: now,
  };
  const { insertedId } = await payments.insertOne(rev, { session });
  rev._id = insertedId;
  await recordMoney({ accountId: orig.accountId, direction: 'out', amount: orig.amount, transactionType: 'payment_reversal', referenceType: 'payment', referenceId: insertedId, userId: user._id, session });
  await logAudit({
    actorId: user._id, action: 'payment.reversed', entityType: 'payment', entityId: orig._id,
    before: { amount: orig.amount, isReversed: false }, after: { reversalId: insertedId, isReversed: true }, reason,
  }, { session });
  return rev;
}

/** Cash/bank/mobile refund to a customer (called from the returns service) */
export async function recordRefund({ sale, amount, method, accountId, transactionReference = '', user, returnId, session }) {
  amount = round2(amount);
  if (!(amount > 0)) return null;
  const account = await resolveAccount(method, accountId, { session });
  const ok = await applySaleDelta(sale._id, { refunded: amount }, { session });
  if (!ok) throw new AppError(409, 'Invoice not found');
  const { number } = await nextNumber('payment', 'PAY', { session });
  const now = new Date();
  const doc = {
    paymentNumber: number, invoiceId: sale._id, orderId: sale.orderId ?? null, customerId: sale.customerId ?? null,
    paymentType: 'refund', method, amount, accountId: account._id, transactionReference,
    verificationStatus: 'verified', returnId, collectedBy: user._id, receivedAt: now, createdAt: now,
  };
  const { insertedId } = await getCollections().payments.insertOne(doc, { session });
  doc._id = insertedId;
  await recordMoney({ accountId: account._id, direction: 'out', amount, transactionType: 'sale_refund', referenceType: 'payment', referenceId: insertedId, userId: user._id, session });
  return doc;
}
