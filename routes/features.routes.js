import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireSuperAdmin } from '../middleware/authorize.js';
import { ALWAYS_ON } from '../config/features.js';
import { changeFlags, describeFeatures, getFlags } from '../services/featureService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();

router.get('/', requireAuth, requireSuperAdmin, h(async (_req, res) => {
  res.json({ features: describeFeatures(await getFlags()), alwaysOn: ALWAYS_ON });
}));

// body: { changes: { advancedReports: false }, confirm?: true }
router.patch('/', requireAuth, requireSuperAdmin, h(async (req, res) => {
  const { changes, confirm } = req.body || {};
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length) throw new AppError(400, 'changes is required');
  const flags = await changeFlags({ changes, confirm, actor: req.user });
  res.json({ features: describeFeatures(flags), alwaysOn: ALWAYS_ON });
}));

export default router;
