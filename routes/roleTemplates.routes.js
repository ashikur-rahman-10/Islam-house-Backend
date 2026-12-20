import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { DASH_CARDS } from '../config/dashboardCards.js';
import { BUILT_IN_TEMPLATES, ALL_ASSIGNABLE, PERMISSION_CATALOG, SUPER_ONLY_PERMISSIONS, P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize, requireSuperAdmin } from '../middleware/authorize.js';
import { logAudit } from '../services/auditService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();

const clean = (body) => {
  const name = String(body?.name || '').trim();
  const permissions = Array.isArray(body?.permissions) ? [...new Set(body.permissions)] : null;
  if (name.length < 2 || name.length > 60) throw new AppError(400, 'Template name must be 2-60 characters');
  if (!permissions) throw new AppError(400, 'permissions must be a list');
  const bad = permissions.find((p) => !ALL_ASSIGNABLE.includes(p));
  if (bad) throw new AppError(400, `Unknown permission: ${bad}`);
  return { name, permissions };
};

// anyone who can edit employees can pick a template; only Super Admin can create/change them
router.get('/', requireAuth, authorize(P.EMPLOYEES_MANAGE), h(async (_req, res) => {
  const custom = await getCollections().roleTemplates.find({}).sort({ name: 1 }).toArray();
  res.json([...BUILT_IN_TEMPLATES, ...custom.map((t) => ({ id: String(t._id), name: t.name, permissions: t.permissions, builtIn: false }))]);
}));

router.get('/catalog', requireAuth, authorize(P.EMPLOYEES_MANAGE), (_req, res) => res.json({ groups: PERMISSION_CATALOG, superOnly: SUPER_ONLY_PERMISSIONS, dashboardCards: DASH_CARDS }));

router.post('/', requireAuth, requireSuperAdmin, h(async (req, res) => {
  const { name, permissions } = clean(req.body);
  const now = new Date();
  const { insertedId } = await getCollections().roleTemplates.insertOne({ name, permissions, createdAt: now, updatedAt: now });
  await logAudit({ actorId: req.user._id, action: 'role_template.created', entityType: 'role_template', entityId: insertedId, after: { name, permissions } });
  res.status(201).json({ id: String(insertedId), name, permissions, builtIn: false });
}));

router.patch('/:id', requireAuth, requireSuperAdmin, h(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const { name, permissions } = clean(req.body);
  const before = await getCollections().roleTemplates.findOne({ _id });
  if (!before) throw new AppError(404, 'Template not found');
  await getCollections().roleTemplates.updateOne({ _id }, { $set: { name, permissions, updatedAt: new Date() } });
  await logAudit({ actorId: req.user._id, action: 'role_template.updated', entityType: 'role_template', entityId: _id, before: { name: before.name, permissions: before.permissions }, after: { name, permissions } });
  res.json({ id: String(_id), name, permissions, builtIn: false });
}));

// Deleting a template never changes employees already created from it (they keep their own copy of the permissions).
router.delete('/:id', requireAuth, requireSuperAdmin, h(async (req, res) => {
  const _id = toObjectId(req.params.id);
  const before = await getCollections().roleTemplates.findOne({ _id });
  if (!before) throw new AppError(404, 'Template not found');
  await getCollections().roleTemplates.deleteOne({ _id });
  await logAudit({ actorId: req.user._id, action: 'role_template.deleted', entityType: 'role_template', entityId: _id, before: { name: before.name } });
  res.json({ ok: true });
}));

export default router;
