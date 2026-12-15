import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { supportSchema } from '../validators/schemas.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { paging } from '../utils/helpers.js';

const router = Router();

router.post('/', validate(supportSchema), h(async (req, res) => {
  await getCollections().supportRequests.insertOne({ ...req.body, status: 'open', createdAt: new Date() });
  res.status(201).json({ ok: true });
}));

router.get('/', requireAuth, authorize(P.SETTINGS_VIEW), h(async (req, res) => {
  const { page, limit, skip } = paging(req.query);
  const col = getCollections().supportRequests;
  const [items, total] = await Promise.all([col.find({}).sort({ createdAt: -1 }).skip(skip).limit(limit).toArray(), col.countDocuments({})]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) });
}));

export default router;
