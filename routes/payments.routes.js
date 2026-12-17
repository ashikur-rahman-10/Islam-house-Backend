import { Router } from 'express';
import { getCollections, runInTransaction } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { reverseSchema, verifySchema } from '../validators/schemas.js';
import { reversePayment, verifyPayment } from '../services/paymentService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { dhakaRange } from '../utils/dateRange.js';
import { paging } from '../utils/helpers.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();
router.use(requireAuth);

router.get('/', authorize(P.PAYMENTS_VIEW, P.PAYMENTS_COLLECT), h(async (req, res) => {
  const { payments } = getCollections();
  const { page, limit, skip } = paging(req.query);
  const f = {};
  if (req.query.status) f.verificationStatus = req.query.status;
  if (req.query.type) f.paymentType = req.query.type;
  if (req.query.method) f.method = req.query.method;
  if (req.query.invoiceId) f.invoiceId = toObjectId(req.query.invoiceId, 'invoiceId');
  if (req.query.from && req.query.to) { const { start, end } = dhakaRange(req.query.from, req.query.to); f.receivedAt = { $gte: start, $lt: end }; }
  const [items, total] = await Promise.all([
    payments.aggregate([
      { $match: f }, { $sort: { receivedAt: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: { from: 'sales', localField: 'invoiceId', foreignField: '_id', as: 's', pipeline: [{ $project: { invoiceNumber: 1 } }] } },
      { $addFields: { invoiceNumber: { $first: '$s.invoiceNumber' } } }, { $project: { s: 0, idempotencyKey: 0 } },
    ]).toArray(),
    payments.countDocuments(f),
  ]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) });
}));

// One payment with everything about it (the page opened from a payment number)
router.get('/by-number/:number', authorize(P.PAYMENTS_VIEW, P.PAYMENTS_COLLECT), h(async (req, res) => {
  const { payments, sales, accounts, users, customers } = getCollections();
  const p = await payments.findOne({ paymentNumber: String(req.params.number) });
  if (!p) throw new AppError(404, 'Payment not found');
  const { idempotencyKey, ...payment } = p;
  const [invoice, account, collector, verifier, customer, reversalOf, reversedBy] = await Promise.all([
    p.invoiceId ? sales.findOne({ _id: p.invoiceId }, { projection: { invoiceNumber: 1, grandTotal: 1, paidAmount: 1, dueAmount: 1, paymentStatus: 1, customerSnapshot: 1, finalizedAt: 1 } }) : null,
    p.accountId ? accounts.findOne({ _id: p.accountId }, { projection: { name: 1, type: 1 } }) : null,
    p.collectedBy ? users.findOne({ _id: p.collectedBy }, { projection: { name: 1 } }) : null,
    p.verifiedBy ? users.findOne({ _id: p.verifiedBy }, { projection: { name: 1 } }) : null,
    p.customerId ? customers.findOne({ _id: p.customerId }, { projection: { name: 1, phone: 1, code: 1 } }) : null,
    p.reversesPaymentId ? payments.findOne({ _id: p.reversesPaymentId }, { projection: { paymentNumber: 1 } }) : null,
    payments.findOne({ reversesPaymentId: p._id }, { projection: { paymentNumber: 1 } }),
  ]);
  res.json({
    payment, invoice, customer,
    accountName: account?.name || '', collectedByName: collector?.name || '', verifiedByName: verifier?.name || '',
    reversalOfNumber: reversalOf?.paymentNumber || '', reversedByNumber: reversedBy?.paymentNumber || '',
  });
}));

router.post('/:id/verify', authorize(P.PAYMENTS_COLLECT), validate(verifySchema), h(async (req, res) => {
  res.json(await runInTransaction((session) => verifyPayment({ paymentId: toObjectId(req.params.id), status: req.body.status, reason: req.body.reason, user: req.user, session })));
}));

router.post('/:id/reverse', authorize(P.PAYMENTS_COLLECT), validate(reverseSchema), h(async (req, res) => {
  res.status(201).json(await runInTransaction((session) => reversePayment({ paymentId: toObjectId(req.params.id), reason: req.body.reason, user: req.user, session })));
}));

export default router;
