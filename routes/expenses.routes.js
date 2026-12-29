import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize, requireSuperAdmin } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { expenseSchema, expenseEditSchema, reverseSchema } from '../validators/schemas.js';
import { addCategory, renameCategory, createExpense, getExpense, listCategories, listExpenses, voidExpense, setCategoryActive, deleteCategory, updateExpense } from '../services/expenseService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

router.get('/', authorize(P.EXPENSES_VIEW, P.EXPENSES_MANAGE), h(async (req, res) => res.json(await listExpenses(req.query))));
router.get('/categories', authorize(P.EXPENSES_VIEW, P.EXPENSES_MANAGE), h(async (req, res) => res.json(await listCategories(req.user))));
router.patch('/categories', authorize(P.EXPENSE_CATEGORY_EDIT), h(async (req, res) => res.json(await renameCategory({ user: req.user, from: req.body?.from, to: req.body?.to, merge: req.body?.merge === true }))));
router.post('/categories', authorize(P.EXPENSE_CATEGORIES), h(async (req, res) => res.status(201).json(await addCategory({ user: req.user, name: req.body?.name }))));
router.patch('/categories/status', requireSuperAdmin, h(async (req, res) => res.json(await setCategoryActive({ user: req.user, name: req.body?.name, active: req.body?.active === true }))));
router.delete('/categories', requireSuperAdmin, h(async (req, res) => res.json(await deleteCategory({ user: req.user, name: req.query.name }))));
router.patch('/:id', requireSuperAdmin, validate(expenseEditSchema), h(async (req, res) => {
  res.json({ expense: await updateExpense({ user: req.user, expenseId: toObjectId(req.params.id), ...req.body }) });
}));
router.get('/:id', authorize(P.EXPENSES_VIEW, P.EXPENSES_MANAGE), h(async (req, res) => res.json({ expense: await getExpense(toObjectId(req.params.id)) })));
router.post('/', authorize(P.EXPENSES_MANAGE), validate(expenseSchema), h(async (req, res) => {
  const r = await createExpense({ user: req.user, body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));
router.post('/:id/void', authorize(P.EXPENSES_MANAGE), validate(reverseSchema), h(async (req, res) => {
  res.json(await voidExpense({ user: req.user, expenseId: toObjectId(req.params.id), reason: req.body.reason }));
}));

export default router;
