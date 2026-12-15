import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { cancelSchema } from '../validators/schemas.js';
import { importSchema, supplierOpeningSchema } from '../validators/production.validators.js';
import * as svc from '../services/migrationService.js';
import { supplierBalances } from '../services/purchaseService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

// Moving old data changes balances, so it is limited to people who may manage settings (Admin / Super Admin)
const router = Router();
router.use(requireAuth, authorize(P.SETTINGS_MANAGE));

router.post('/import', validate(importSchema), h(async (req, res) => res.json(await svc.importData({ user: req.user, ...req.body }))));
router.get('/opening-dues', h(async (_req, res) => res.json(await svc.listOpeningDues())));
router.post('/opening-dues/:id/cancel', validate(cancelSchema), h(async (req, res) => res.json(await svc.cancelOpeningDue({ user: req.user, id: toObjectId(req.params.id), reason: req.body.reason || 'Entered by mistake' }))));
router.get('/sales-history', h(async (_req, res) => res.json(await svc.listHistory())));
router.get('/suppliers', h(async (_req, res) => res.json(await supplierBalances())));
router.post('/supplier-opening', validate(supplierOpeningSchema), h(async (req, res) => res.json(await svc.setSupplierOpening({ user: req.user, ...req.body }))));
export default router;
