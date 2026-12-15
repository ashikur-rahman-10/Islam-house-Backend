import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { accountSchema } from '../validators/schemas.js';
import { balances } from '../services/accountService.js';
import { logAudit } from '../services/auditService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();
router.use(requireAuth);

// Staff who take payments need the account list to pick where money goes
router.get('/', authorize(P.PAYMENTS_VIEW, P.PAYMENTS_COLLECT, P.PAYMENTS_COLLECT_OWN, P.EXPENSES_VIEW, P.PURCHASES_MANAGE, P.POS_SELL), h(async (req, res) => {
  const list = await balances();
  const canSeeMoney = req.user.effectivePermissions.includes('*') || req.user.effectivePermissions.includes(P.PAYMENTS_VIEW);
  res.json(canSeeMoney ? list : list.map(({ _id, name, type, provider, status }) => ({ _id, name, type, provider, status })));
}));

router.post('/', authorize(P.SETTINGS_MANAGE), validate(accountSchema), h(async (req, res) => {
  const doc = { provider: null, openingBalance: 0, ...req.body, status: 'active', createdAt: new Date() };
  const { insertedId } = await getCollections().accounts.insertOne(doc);
  await logAudit({ actorId: req.user._id, action: 'account.created', entityType: 'account', entityId: insertedId, after: doc });
  res.status(201).json({ ...doc, _id: insertedId });
}));

export default router;
