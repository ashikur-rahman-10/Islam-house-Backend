import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { posSaleSchema } from '../validators/schemas.js';
import { createPosSale } from '../services/salesService.js';
import { offlineBooks, offlineConfig, offlineCustomers } from '../services/offlineService.js';
import { toObjectId } from '../utils/objectId.js';
import { listInvoices } from '../services/invoiceService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();
router.use(requireAuth);

router.post('/sales', authorize(P.POS_SELL), validate(posSaleSchema), h(async (req, res) => {
  const r = await createPosSale({ user: req.user, body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));

// the copy of items and customers the counter PC keeps so that it can bill without internet
const cursor = (q) => ({ ...q, after: q.after ? toObjectId(String(q.after)) : null });
router.get('/offline/books', authorize(P.POS_SELL), h(async (req, res) => res.json(await offlineBooks(cursor(req.query), req.user))));
router.get('/offline/customers', authorize(P.POS_SELL), h(async (req, res) => res.json(await offlineCustomers(cursor(req.query)))));
router.get('/offline/config', authorize(P.POS_SELL), h(async (_req, res) => res.json(await offlineConfig())));

router.get('/sales', authorize(P.POS_SELL, P.SALES_VIEW_ALL, P.SALES_VIEW_OWN), h(async (req, res) => {
  res.json(await listInvoices({ ...req.query, channel: 'offline' }, req.user));
}));

export default router;
