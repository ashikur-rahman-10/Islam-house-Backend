import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { supplierPaymentCreateSchema } from '../validators/schemas.js';
import { addSupplierPayment, getSupplierPayment, listSupplierPayments, vendorLedger } from '../services/supplierPaymentService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

// history + search (payment no., vendor name, bill no.) + date range; ?all=1 returns everything that matches, for printing
router.get('/', authorize(P.SUPPLIER_PAYMENTS_VIEW), h(async (req, res) => res.json(await listSupplierPayments(req.query))));
router.post('/', authorize(P.SUPPLIER_PAYMENTS_ADD), validate(supplierPaymentCreateSchema), h(async (req, res) => {
  const r = await addSupplierPayment({ user: req.user, body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));
// the bills of one vendor (open and paid) for the payment form
router.get('/bills/:supplierId', authorize(P.SUPPLIER_PAYMENTS_ADD, P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIERS_VIEW), h(async (req, res) => res.json(await vendorLedger(toObjectId(req.params.supplierId)))));
router.get('/:id', authorize(P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD), h(async (req, res) => res.json({ payment: await getSupplierPayment(toObjectId(req.params.id)) })));

export default router;
