import { Router } from 'express';
import { P, hasPermission } from '../config/permissions.js';
import { getCollections } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { listAuditSchema } from '../validators/audit.validators.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth, authorize(P.AUDIT_VIEW, P.AUDIT_VIEW_LIMITED));

router.get('/', validate(listAuditSchema), asyncHandler(async (req, res) => {
  const { auditLogs } = getCollections();
  const { page, limit, entityType, action, actorId, from, to } = req.query;

  const filter = {};
  if (entityType) filter.entityType = entityType;
  if (action) filter.action = action;
  if (from || to) filter.createdAt = { ...(from && { $gte: from }), ...(to && { $lte: to }) };

  // "Limited" audit access: users without full audit.view only see their own actions
  if (hasPermission(req.user, P.AUDIT_VIEW)) {
    if (actorId) filter.actorId = toObjectId(actorId, 'actorId');
  } else {
    filter.actorId = req.user._id;
  }

  const [items, total] = await Promise.all([
    auditLogs.aggregate([
      { $match: filter },
      { $sort: { createdAt: -1 } },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      { $lookup: { from: 'users', localField: 'actorId', foreignField: '_id', as: 'actor' } },
      { $addFields: { actorName: { $first: '$actor.name' }, actorRole: { $first: '$actor.role' } } },
      { $project: { actor: 0 } },
    ]).toArray(),
    auditLogs.countDocuments(filter),
  ]);

  res.json({ items, total, page, pages: Math.ceil(total / limit) });
}));

export default router;
