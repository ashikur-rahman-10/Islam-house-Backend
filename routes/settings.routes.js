import { Router } from 'express';
import { P, ROLES } from '../config/permissions.js';
import { getCollections } from '../config/db.js';
import { defaultSettings } from '../config/defaultSettings.js';
import { getSettings } from '../services/settingsService.js';
import { activeAccounts, publicAccount } from '../services/paymentAccounts.js';
import { revalidate } from '../middleware/cache.js';
import { getFlags } from '../services/featureService.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { updateSettingsSchema } from '../validators/settings.validators.js';
import { logAudit } from '../services/auditService.js';
import { CATALOG_PRESETS } from '../config/catalogPresets.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { flatten } from '../utils/flatten.js';

const router = Router();
const SETTINGS_ID = 'app-settings';

const loadSettings = getSettings;

// Public: only what the storefront needs (no internal settings)
router.get('/public', revalidate, asyncHandler(async (_req, res) => {
  const s = await loadSettings();
  const featureFlags = await getFlags();
  res.json({
    featureFlags, company: s.company, currency: s.currency, timezone: s.timezone,
    paymentMethods: s.paymentMethods, paymentAccounts: activeAccounts(s).map(publicAccount), shipping: s.shipping,
    site: s.site, theme: s.theme, catalog: s.catalog,
    pos: { allowPriceChange: s.pos?.allowPriceChange === true },
    invoice: { defaultSize: s.invoice.defaultSize, shopNameLanguage: s.invoice.shopNameLanguage || 'en', enableBarcode: s.invoice.enableBarcode, enableQr: s.invoice.enableQr },
  });
}));

router.use(requireAuth);

// ready-made shop types (labels + fields) to start from
router.get('/presets', authorize(P.SETTINGS_VIEW), (_req, res) => res.json(CATALOG_PRESETS));

router.get('/', authorize(P.SETTINGS_VIEW), asyncHandler(async (_req, res) => {
  res.json(await loadSettings());
}));

router.patch('/', authorize(P.SETTINGS_MANAGE), validate(updateSettingsSchema),
  asyncHandler(async (req, res) => {
    // Admin has limited access: money/stock rules are Super Admin only
    const touchesSensitive = req.body.paymentMethods || req.body.paymentAccounts || req.body.stock || req.body.pos;
    if (touchesSensitive && req.user.role !== ROLES.SUPER_ADMIN) {
      throw new AppError(403, 'Only Super Admin can change payment methods or stock rules');
    }

    const { settings } = getCollections();
    const before = await loadSettings();
    // make sure the settings document exists with defaults, then apply only the changed fields
    await settings.updateOne(
      { _id: SETTINGS_ID },
      { $setOnInsert: { ...defaultSettings } },
      { upsert: true },
    );
    await settings.updateOne(
      { _id: SETTINGS_ID },
      { $set: { ...flatten(req.body), updatedAt: new Date() } },
    );
    const after = await loadSettings();

    await logAudit({
      actorId: req.user._id, action: 'settings.updated', entityType: 'settings',
      entityId: null, before, after,
    });
    res.json(after);
  }));

export default router;
