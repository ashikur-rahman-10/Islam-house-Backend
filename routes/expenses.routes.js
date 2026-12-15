import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { expenseSchema, reverseSchema } from '../validators/schemas.js';
import { createExpense, listExpenses, voidExpense } from '../services/expenseService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

router.get('/', authorize(P.EXPENSES_VIEW, P.EXPENSES_MANAGE), h(async (req, res) => res.json(await listExpenses(req.query))));
router.post('/', authorize(P.EXPENSES_MANAGE), validate(expenseSchema), h(async (req, res) => {
  const r = await createExpense({ user: req.user, body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));
router.post('/:id/void', authorize(P.EXPENSES_MANAGE), validate(reverseSchema), h(async (req, res) => {
  res.json(await voidExpense({ user: req.user, expenseId: toObjectId(req.params.id), reason: req.body.reason }));
}));

export default router;
