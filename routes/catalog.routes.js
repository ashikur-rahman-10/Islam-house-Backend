import { nameValues } from '../services/auditValues.js';
import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { catalogSchema, catalogUpdateSchema } from '../validators/schemas.js';
import { revalidate } from '../middleware/cache.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';
import { buildNameKey, buildSearchName } from '../utils/search.js';
import { logAudit } from '../services/auditService.js';
import { changedFields } from '../utils/diff.js';

const TYPES = ['authors', 'translators', 'editors', 'publishers', 'categories'];
const router = Router();

router.param('type', (req, _res, next, type) => (TYPES.includes(type) ? next() : next(new AppError(404, 'Unknown catalog type'))));

router.get('/:type', revalidate, h(async (req, res) => {
  res.json(await getCollections()[req.params.type].find({ status: { $ne: 'hidden' } }).sort({ name: 1 }).limit(1000).toArray());
}));

// staff view for the name manager: includes hidden entries so they can be shown again
router.get('/:type/all', requireAuth, authorize(P.BOOKS_MANAGE), h(async (req, res) => {
  res.json(await getCollections()[req.params.type].find({}).sort({ name: 1 }).limit(2000).toArray());
}));

router.post('/:type', requireAuth, authorize(P.BOOKS_MANAGE), validate(catalogSchema), h(async (req, res) => {
  const col = getCollections()[req.params.type];
  const now = new Date();
  const doc = { ...req.body, searchName: buildSearchName(req.body), searchKey: buildNameKey(req.body), status: 'active', createdAt: now, updatedAt: now };
  if (await col.findOne({ name: doc.name })) throw new AppError(409, 'This name already exists');
  const { insertedId } = await col.insertOne(doc);
  await logAudit({ actorId: req.user._id, action: `${req.params.type}.created`, entityType: req.params.type, entityId: insertedId, label: doc.name, full: { before: null, after: nameValues(doc) } });
  res.status(201).json({ ...doc, _id: insertedId });
}));

router.patch('/:type/:id', requireAuth, authorize(P.BOOKS_MANAGE), validate(catalogUpdateSchema), h(async (req, res) => {
  const col = getCollections()[req.params.type];
  const _id = toObjectId(req.params.id);
  const cur = await col.findOne({ _id });
  if (!cur) throw new AppError(404, 'Not found');
  const set = { ...req.body, updatedAt: new Date() };
  if ('name' in req.body || 'nameAlt' in req.body) {
    const merged = { name: req.body.name ?? cur.name, nameAlt: 'nameAlt' in req.body ? req.body.nameAlt : cur.nameAlt };
    set.searchName = buildSearchName(merged);
    set.searchKey = buildNameKey(merged);
  }
  const r = await col.findOneAndUpdate({ _id }, { $set: set }, { returnDocument: 'after' });
  if (!r) throw new AppError(404, 'Not found');
  // books keep pointing at the same record, so a rename shows everywhere at once; old invoices keep the name they were printed with
  const diff = changedFields(cur, r, ['name', 'nameAlt', 'status', 'bio', 'imageUrl']);
  if (diff) await logAudit({ actorId: req.user._id, action: `${req.params.type}.updated`, entityType: req.params.type, entityId: _id, label: r.name, full: { before: nameValues(cur), after: nameValues(r) } });
  res.json(r);
}));

export default router;
