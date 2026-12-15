import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { purchaseSchema, supplierPaymentSchema, cancelSchema } from '../validators/schemas.js';
import * as svc from '../services/purchaseService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

router.get('/', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_VIEW), h(async (req, res) => {
  const q = { ...req.query };
  if (q.supplierId) q.supplierId = toObjectId(q.supplierId, 'supplierId');
  res.json(await svc.listPurchases(q));
}));

router.post('/', authorize(P.PURCHASES_MANAGE), validate(purchaseSchema), h(async (req, res) => {
  const { purchase, duplicate } = await svc.createPurchase({ user: req.user, body: req.body });
  res.status(duplicate ? 200 : 201).json({ purchase, duplicate });
}));

// supplier payments (must be declared before /:id routes)
router.post('/supplier-payments', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_COLLECT), validate(supplierPaymentSchema), h(async (req, res) => {
  res.status(201).json(await svc.paySupplier({ user: req.user, body: req.body }));
}));

router.post('/:id/receive', authorize(P.PURCHASES_MANAGE), h(async (req, res) => {
  res.json(await svc.receivePurchase({ user: req.user, purchaseId: toObjectId(req.params.id) }));
}));
router.post('/:id/cancel', authorize(P.PURCHASES_MANAGE), validate(cancelSchema), h(async (req, res) => {
  res.json(await svc.cancelPurchase({ user: req.user, purchaseId: toObjectId(req.params.id), reason: req.body.reason }));
}));

export default router;
