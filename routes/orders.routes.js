import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { orderSchema, orderStatusSchema, orderPaymentSchema, cancelSchema } from '../validators/schemas.js';
import * as svc from '../services/orderService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();
router.use(requireAuth);

// ---- customer ----
router.post('/', validate(orderSchema), h(async (req, res) => {
  const { order, duplicate } = await svc.createOrder({ user: req.user, body: req.body });
  res.status(duplicate ? 200 : 201).json({ order, duplicate });
}));
router.get('/my', h(async (req, res) => res.json(await svc.listMine(req.user, req.query))));
router.get('/my/:id', h(async (req, res) => res.json(await svc.getMine(req.user, toObjectId(req.params.id)))));
router.post('/my/:id/cancel', validate(cancelSchema), h(async (req, res) => {
  res.json(await svc.cancelOrder({ user: req.user, orderId: toObjectId(req.params.id), reason: req.body.reason, asCustomer: true }));
}));
router.post('/my/:id/payment', validate(orderPaymentSchema), h(async (req, res) => {
  res.status(201).json(await svc.submitOrderPayment({ user: req.user, orderId: toObjectId(req.params.id), body: req.body }));
}));
// customer's own invoice copy (only after the order has been dispatched)
router.get('/my/:id/invoice', h(async (req, res) => {
  const order = await svc.getMine(req.user, toObjectId(req.params.id));
  if (!order.invoiceId) throw new AppError(404, 'Invoice is created when the order is shipped');
  const sale = await getCollections().sales.findOne({ _id: order.invoiceId }, { projection: { 'items.unitCostSnapshot': 0, 'items.costTotal': 0, idempotencyKey: 0 } });
  res.json(sale);
}));

// ---- staff ----
// how many online orders are brand new (placed, not yet confirmed): drives the badge on the menu
router.get('/new-count', authorize(P.ORDERS_MANAGE), h(async (_req, res) => res.json({ count: await svc.countNew() })));
router.get('/', authorize(P.ORDERS_MANAGE), h(async (req, res) => res.json(await svc.listAll(req.query))));
router.get('/:id', authorize(P.ORDERS_MANAGE), h(async (req, res) => res.json(await svc.getOne(toObjectId(req.params.id)))));
router.patch('/:id/status', authorize(P.ORDERS_MANAGE), validate(orderStatusSchema), h(async (req, res) => {
  res.json(await svc.updateStatus({ user: req.user, orderId: toObjectId(req.params.id), status: req.body.status, collect: req.body.collect }));
}));

export default router;
