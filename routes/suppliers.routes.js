import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { supplierSchema } from '../validators/schemas.js';
import { supplierBalances } from '../services/purchaseService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();
router.use(requireAuth);

router.get('/', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_VIEW), h(async (_req, res) => res.json(await supplierBalances())));

router.post('/', authorize(P.PURCHASES_MANAGE), validate(supplierSchema), h(async (req, res) => {
  const doc = { phone: '', address: '', openingBalance: 0, status: 'active', ...req.body, createdAt: new Date() };
  const { insertedId } = await getCollections().suppliers.insertOne(doc);
  res.status(201).json({ ...doc, _id: insertedId });
}));

router.patch('/:id', authorize(P.PURCHASES_MANAGE), validate(supplierSchema.extend({ body: supplierSchema.shape.body.partial() })), h(async (req, res) => {
  const { openingBalance, ...rest } = req.body; // opening balance is fixed once set (changes would silently alter balances)
  void openingBalance;
  const r = await getCollections().suppliers.findOneAndUpdate({ _id: toObjectId(req.params.id) }, { $set: rest }, { returnDocument: 'after' });
  if (!r) throw new AppError(404, 'Supplier not found');
  res.json(r);
}));

export default router;
