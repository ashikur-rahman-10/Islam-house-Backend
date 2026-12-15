import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { returnSchema } from '../validators/schemas.js';
import { createReturn, listReturns } from '../services/returnService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth, authorize(P.PAYMENTS_COLLECT));

router.post('/', validate(returnSchema), h(async (req, res) => {
  const r = await createReturn({ user: req.user, body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));
router.get('/', h(async (req, res) => {
  const q = { ...req.query };
  if (q.invoiceId) q.invoiceId = toObjectId(q.invoiceId, 'invoiceId');
  res.json(await listReturns(q));
}));

export default router;
