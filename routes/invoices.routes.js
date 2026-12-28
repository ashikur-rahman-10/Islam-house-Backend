import { Router } from 'express';
import { getCollections, runInTransaction } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { assignCustomerSchema, editInvoiceSchema, settlementSchema } from '../validators/schemas.js';
import { assignCustomerToInvoice } from '../services/customerService.js';
import { getInvoice, issueToken, listInvoices, verifyToken } from '../services/invoiceService.js';
import { editInvoice } from '../services/saleEditService.js';
import { recordPayment } from '../services/paymentService.js';
import { withIdempotency } from '../utils/idempotency.js';
import { scopedKey } from '../utils/helpers.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();

// Public QR verification (declared first). Limited, non-sensitive data only.
router.get('/verify/:token', h(async (req, res) => res.json(await verifyToken(req.params.token))));

router.use(requireAuth);
const viewers = [P.SALES_VIEW_ALL, P.SALES_VIEW_OWN, P.PAYMENTS_VIEW];

router.get('/', authorize(...viewers), h(async (req, res) => res.json(await listInvoices(req.query, req.user))));
router.get('/:invoiceNumber', authorize(...viewers), h(async (req, res) => res.json(await getInvoice(req.params.invoiceNumber, req.user))));

// fresh QR link for (re)printing - the raw token is never stored
router.post('/:id/qr-token', authorize(...viewers), h(async (req, res) => {
  const sale = await getCollections().sales.findOne({ _id: toObjectId(req.params.id) }, { projection: { salesExecutiveId: 1 } });
  if (!sale) throw new AppError(404, 'Invoice not found');
  if (!hasPermission(req.user, P.SALES_VIEW_ALL) && String(sale.salesExecutiveId) !== String(req.user._id)) throw new AppError(403, 'Not your invoice');
  res.json({ token: await issueToken(sale._id) });
}));

// attach a registered customer to a walk-in invoice (authorised + audited)
router.patch('/:id/customer', authorize(P.PAYMENTS_COLLECT), validate(assignCustomerSchema), h(async (req, res) => {
  res.json(await assignCustomerToInvoice({ invoiceId: toObjectId(req.params.id), ...req.body, user: req.user }));
}));

// edit an invoice in place (permission + per-person time window are both checked inside the service)
router.patch('/:id/edit', authorize(P.INVOICES_EDIT), validate(editInvoiceSchema), h(async (req, res) => {
  res.json({ invoice: await editInvoice({ invoiceId: toObjectId(req.params.id), user: req.user, body: req.body }) });
}));

// customer due settlement (partial or full)
router.post('/:id/settlements', authorize(P.PAYMENTS_COLLECT, P.PAYMENTS_COLLECT_OWN), validate(settlementSchema), h(async (req, res) => {
  const { payments, sales } = getCollections();
  const id = toObjectId(req.params.id);
  const canVerify = hasPermission(req.user, P.PAYMENTS_COLLECT);
  const key = scopedKey(req.user, req.body.requestId);
  const { doc, duplicate } = await withIdempotency(payments, key, () => runInTransaction(async (session) => {
    const invoice = await sales.findOne({ _id: id }, { session });
    if (!invoice) throw new AppError(404, 'Invoice not found');
    if (!canVerify && String(invoice.salesExecutiveId) !== String(req.user._id)) throw new AppError(403, 'You can only collect on your own invoices');
    if (invoice.dueAmount <= 0) throw new AppError(409, 'This invoice has nothing due');
    const { requestId, ...pay } = req.body; void requestId;
    return recordPayment({ invoice, ...pay, dueCollection: true, user: req.user, canVerify, idempotencyKey: key, session });
  }));
  res.status(duplicate ? 200 : 201).json({ payment: doc, duplicate });
}));

export default router;
