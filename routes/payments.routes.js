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

router.post('/:id/verify', authorize(P.PAYMENTS_COLLECT), validate(verifySchema), h(async (req, res) => {
  res.json(await runInTransaction((session) => verifyPayment({ paymentId: toObjectId(req.params.id), status: req.body.status, reason: req.body.reason, user: req.user, session })));
}));

router.post('/:id/reverse', authorize(P.PAYMENTS_COLLECT), validate(reverseSchema), h(async (req, res) => {
  res.status(201).json(await runInTransaction((session) => reversePayment({ paymentId: toObjectId(req.params.id), reason: req.body.reason, user: req.user, session })));
}));

export default router;
