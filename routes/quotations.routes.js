import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { requireFeature } from '../middleware/requireFeature.js';
import { quotationCreateSchema, quotationUpdateSchema, quotationActionSchema } from '../validators/schemas.js';
import * as svc from '../services/quotationService.js';
import { reserveForQuotation, releaseForQuotation, releaseExpiredReservations } from '../services/quotationReservation.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();



router.get('/', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE, P.QUOTATIONS_VIEW_ALL, P.QUOTATIONS_APPROVE, P.QUOTATIONS_CONVERT), h(async (req, res) => res.json(await svc.listQuotations({ user: req.user, query: req.query }))));
router.post('/', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE), validate(quotationCreateSchema), h(async (req, res) => {
  const { quotation, duplicate } = await svc.createQuotation({ user: req.user, body: req.body });
  res.status(duplicate ? 200 : 201).json(quotation);
}));
router.get('/:id', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE, P.QUOTATIONS_VIEW_ALL, P.QUOTATIONS_APPROVE, P.QUOTATIONS_CONVERT), h(async (req, res) => res.json(await svc.getQuotation({ user: req.user, id: toObjectId(req.params.id) }))));
router.patch('/:id', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE), validate(quotationUpdateSchema), h(async (req, res) => {
  res.json(await svc.updateQuotation({ user: req.user, id: toObjectId(req.params.id), body: req.body }));
}));

router.post('/:id/submit', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'submit' }))));
router.post('/:id/withdraw', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'withdraw' }))));
router.post('/:id/approve', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_APPROVE), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'approve' }))));
router.post('/:id/decline', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_APPROVE), validate(quotationActionSchema), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'decline', reason: req.body.reason || '' }))));
router.post('/:id/accept', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE, P.QUOTATIONS_APPROVE), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'accept' }))));
router.post('/:id/reject', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE, P.QUOTATIONS_APPROVE), validate(quotationActionSchema), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'reject', reason: req.body.reason || '' }))));
router.post('/:id/cancel', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CREATE, P.QUOTATIONS_APPROVE), h(async (req, res) => res.json(await svc.transition({ user: req.user, id: toObjectId(req.params.id), action: 'cancel' }))));
router.post('/release-expired', requireAuth, requireFeature('quotations'), requireFeature('quotationReservation'), authorize(P.QUOTATIONS_RESERVE), h(async (_req, res) => res.json({ released: await releaseExpiredReservations() })));
router.post('/:id/reserve', requireAuth, requireFeature('quotations'), requireFeature('quotationReservation'), authorize(P.QUOTATIONS_RESERVE), h(async (req, res) => res.json(await reserveForQuotation({ user: req.user, id: toObjectId(req.params.id) }))));
router.post('/:id/release', requireAuth, requireFeature('quotations'), requireFeature('quotationReservation'), authorize(P.QUOTATIONS_RESERVE), h(async (req, res) => res.json(await releaseForQuotation({ user: req.user, id: toObjectId(req.params.id) }))));
router.post('/:id/convert', requireAuth, requireFeature('quotations'), authorize(P.QUOTATIONS_CONVERT), validate(quotationActionSchema), h(async (req, res) => {
  const r = await svc.convertQuotation({ user: req.user, id: toObjectId(req.params.id), body: req.body });
  res.status(r.duplicate ? 200 : 201).json(r);
}));

export default router;
