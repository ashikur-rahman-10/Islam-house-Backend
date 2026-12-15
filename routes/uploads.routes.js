import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { requireFeature } from '../middleware/requireFeature.js';
import { uploadCoverSchema } from '../validators/schemas.js';
import { uploadCover } from '../services/imageService.js';
import { logAudit } from '../services/auditService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();

// JSON body { image: <base64 or data URL>, name? }  ->  { url, displayUrl, thumbUrl, mediumUrl }
router.post('/cover', requireAuth, authorize(P.BOOKS_MANAGE), validate(uploadCoverSchema), h(async (req, res) => {
  const r = await uploadCover(req.body);
  await logAudit({ actorId: req.user._id, action: 'book.cover_uploaded', entityType: 'upload', after: { url: r.url } });
  res.status(201).json(r);
}));

// Company logo (Settings -> Logo). Same checks as covers; needs permission to manage settings.
router.post('/logo', requireAuth, authorize(P.SETTINGS_MANAGE), validate(uploadCoverSchema), h(async (req, res) => {
  const r = await uploadCover({ image: req.body.image, name: req.body.name || 'logo' });
  await logAudit({ actorId: req.user._id, action: 'settings.logo_uploaded', entityType: 'settings', after: { url: r.url } });
  res.status(201).json(r);
}));

// Banner pictures (desktop / mobile). Same ImgBB storage service and the same file checks as covers.
router.post('/banner', requireAuth, requireFeature('banners'), authorize(P.BANNERS_MANAGE), validate(uploadCoverSchema), h(async (req, res) => {
  const r = await uploadCover({ image: req.body.image, name: req.body.name || 'banner' });
  await logAudit({ actorId: req.user._id, action: 'banner.image_uploaded', entityType: 'upload', after: { url: r.url } });
  res.status(201).json(r);
}));

// QR picture for a payment account (Super Admin changes payment settings, so the same permission is required)
router.post('/payment-qr', requireAuth, authorize(P.SETTINGS_MANAGE), validate(uploadCoverSchema), h(async (req, res) => {
  const r = await uploadCover({ image: req.body.image, name: req.body.name || 'payment-qr' });
  await logAudit({ actorId: req.user._id, action: 'payment_qr.uploaded', entityType: 'upload', after: { url: r.url } });
  res.status(201).json(r);
}));

export default router;
