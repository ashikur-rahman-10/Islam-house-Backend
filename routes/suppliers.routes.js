import { supplierValues } from '../services/auditValues.js';
import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { supplierSchema } from '../validators/schemas.js';
import { supplierBalances } from '../services/purchaseService.js';
import { getSupplierDetail, getSupplierStatement } from '../services/supplierPaymentService.js';
import { logAudit } from '../services/auditService.js';
import { escapeRegex } from '../utils/helpers.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();
router.use(requireAuth);

const sameName = (name, exceptId) => getCollections().suppliers.findOne({ name: new RegExp(`^${escapeRegex(name.trim())}$`, 'i'), ...(exceptId && { _id: { $ne: exceptId } }) }, { projection: { _id: 1 } });

// the list also feeds the purchase form and the payment form, so anyone who needs a supplier name may read it
router.get('/', authorize(P.SUPPLIERS_VIEW, P.PURCHASES_MANAGE, P.PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD), h(async (_req, res) => res.json(await supplierBalances())));
router.get('/:id/statement', authorize(P.SUPPLIERS_VIEW), h(async (req, res) => res.json(await getSupplierStatement(toObjectId(req.params.id), req.query))));
router.get('/:id', authorize(P.SUPPLIERS_VIEW), h(async (req, res) => res.json(await getSupplierDetail(toObjectId(req.params.id)))));

router.post('/', authorize(P.SUPPLIERS_ADD), validate(supplierSchema), h(async (req, res) => {
  if (await sameName(req.body.name)) throw new AppError(409, 'A supplier with this name already exists');
  const doc = { phone: '', address: '', openingBalance: 0, status: 'active', ...req.body, createdAt: new Date(), createdBy: req.user._id };
  const { insertedId } = await getCollections().suppliers.insertOne(doc);
  await logAudit({ actorId: req.user._id, action: 'supplier.created', entityType: 'supplier', entityId: insertedId, label: doc.name, full: { before: null, after: supplierValues(doc) } });
  res.status(201).json({ ...doc, _id: insertedId });
}));

router.patch('/:id', authorize(P.SUPPLIERS_EDIT), validate(supplierSchema.extend({ body: supplierSchema.shape.body.partial() })), h(async (req, res) => {
  const { openingBalance, ...rest } = req.body; // opening balance is fixed once set (changes would silently alter balances)
  void openingBalance;
  const _id = toObjectId(req.params.id);
  if (rest.name && (await sameName(rest.name, _id))) throw new AppError(409, 'A supplier with this name already exists');
  const before = await getCollections().suppliers.findOne({ _id });
  if (!before) throw new AppError(404, 'Supplier not found');
  const r = await getCollections().suppliers.findOneAndUpdate({ _id }, { $set: { ...rest, updatedAt: new Date() } }, { returnDocument: 'after' });
  await logAudit({ actorId: req.user._id, action: 'supplier.updated', entityType: 'supplier', entityId: _id, label: r.name, full: { before: supplierValues(before), after: supplierValues(r) } });
  res.json(r);
}));

export default router;
