import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { bannerProblems, isLive, sortBanners } from '../config/bannerRules.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { requireFeature } from '../middleware/requireFeature.js';
import { bannerCreateSchema, bannerUpdateSchema, bannerReorderSchema } from '../validators/schemas.js';
import { revalidate } from '../middleware/cache.js';
import { featureEnabled } from '../services/featureService.js';
import { logAudit } from '../services/auditService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
const publicShape = ({ _id, title, description, theme, bgColor, textColor, ctaText, ctaLink, desktopImageUrl, mobileImageUrl }) =>
  ({ _id, title, description, theme, bgColor, textColor, ctaText, ctaLink, desktopImageUrl, mobileImageUrl });

// public: only live banners; empty when the feature is off so the storefront falls back to its normal slider
router.get('/', revalidate, h(async (_req, res) => {
  if (!(await featureEnabled('banners'))) return res.json([]);
  const all = await getCollections().banners.find({ status: 'active' }).toArray();
  res.json(sortBanners(all.filter((b) => isLive(b))).map(publicShape));
}));



router.get('/manage', requireAuth, requireFeature('banners'), authorize(P.BANNERS_MANAGE), h(async (_req, res) => {
  const all = await getCollections().banners.find({}).toArray();
  const now = new Date();
  res.json(sortBanners(all).map((b) => ({ ...b, live: isLive(b, now) })));
}));

router.post('/', requireAuth, requireFeature('banners'), authorize(P.BANNERS_MANAGE), validate(bannerCreateSchema), h(async (req, res) => {
  const problems = bannerProblems(req.body);
  if (problems.length) throw new AppError(400, problems.join('. '));
  const { banners } = getCollections();
  const last = await banners.find({}).sort({ order: -1 }).limit(1).toArray();
  const now = new Date();
  const doc = { theme: 'green', status: 'inactive', ...req.body, order: req.body.order ?? ((last[0]?.order ?? -1) + 1), createdBy: req.user._id, createdAt: now, updatedAt: now };
  const { insertedId } = await banners.insertOne(doc);
  await logAudit({ actorId: req.user._id, action: 'banner.created', entityType: 'banner', entityId: insertedId, after: { title: doc.title, status: doc.status } });
  res.status(201).json({ ...doc, _id: insertedId });
}));

router.patch('/reorder', requireAuth, requireFeature('banners'), authorize(P.BANNERS_MANAGE), validate(bannerReorderSchema), h(async (req, res) => {
  const { banners } = getCollections();
  const ids = req.body.ids.map((i) => toObjectId(i));
  await banners.bulkWrite(ids.map((_id, order) => ({ updateOne: { filter: { _id }, update: { $set: { order, updatedAt: new Date() } } } })));
  await logAudit({ actorId: req.user._id, action: 'banner.reordered', entityType: 'banner', after: { count: ids.length } });
  res.json({ ok: true });
}));

router.patch('/:id', requireAuth, requireFeature('banners'), authorize(P.BANNERS_MANAGE), validate(bannerUpdateSchema), h(async (req, res) => {
  const { banners } = getCollections();
  const _id = toObjectId(req.params.id);
  const before = await banners.findOne({ _id });
  if (!before) throw new AppError(404, 'Banner not found');
  const merged = { ...before, ...req.body };
  const problems = bannerProblems(merged);
  if (problems.length) throw new AppError(400, problems.join('. '));
  await banners.updateOne({ _id }, { $set: { ...req.body, updatedAt: new Date() } });
  await logAudit({ actorId: req.user._id, action: 'banner.updated', entityType: 'banner', entityId: _id, before: { status: before.status, title: before.title }, after: { status: merged.status, title: merged.title } });
  res.json(await banners.findOne({ _id }));
}));

export default router;
