import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { cancelSchema } from '../validators/schemas.js';
import { addLineSchema, completeJobSchema, createJobSchema, payLineSchema } from '../validators/production.validators.js';
import * as svc from '../services/productionService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

// same permissions as purchases: whoever manages purchases manages production
router.get('/', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_VIEW), h(async (req, res) => res.json(await svc.listJobs(req.query))));
router.get('/:id', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_VIEW), h(async (req, res) => res.json(await svc.getJob(toObjectId(req.params.id)))));
router.post('/', authorize(P.PURCHASES_MANAGE), validate(createJobSchema), h(async (req, res) => res.status(201).json(await svc.createJob({ user: req.user, body: req.body }))));
router.post('/:id/lines', authorize(P.PURCHASES_MANAGE), validate(addLineSchema), h(async (req, res) => res.status(201).json(await svc.addLine({ user: req.user, jobId: toObjectId(req.params.id), body: req.body }))));
router.delete('/:id/lines/:lineId', authorize(P.PURCHASES_MANAGE), h(async (req, res) => res.json(await svc.removeLine({ user: req.user, jobId: toObjectId(req.params.id), lineId: toObjectId(req.params.lineId) }))));
router.post('/:id/lines/:lineId/pay', authorize(P.PURCHASES_MANAGE, P.PAYMENTS_COLLECT), validate(payLineSchema), h(async (req, res) => res.json(await svc.payLine({ user: req.user, jobId: toObjectId(req.params.id), lineId: toObjectId(req.params.lineId), body: req.body }))));
router.post('/:id/complete', authorize(P.PURCHASES_MANAGE), validate(completeJobSchema), h(async (req, res) => res.json(await svc.completeJob({ user: req.user, jobId: toObjectId(req.params.id), body: req.body }))));
router.post('/:id/cancel', authorize(P.PURCHASES_MANAGE), validate(cancelSchema), h(async (req, res) => res.json(await svc.cancelJob({ user: req.user, jobId: toObjectId(req.params.id), reason: req.body.reason }))));
export default router;
