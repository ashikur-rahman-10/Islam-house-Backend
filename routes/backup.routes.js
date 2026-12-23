import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { backupOverview, clearAllData, confirmWith, exportPage, restoreChunk, restoreFinish, restoreStart } from '../services/backupService.js';
import { deleteOptions, deleteParts } from '../services/partialDeleteService.js';

// Super Admin only (the permission is on the super-only list). Everything moves in pieces under 3 MB so it works on Vercel too.
const router = Router();
router.use(requireAuth);

router.get('/overview', authorize(P.DATA_BACKUP), h(async (req, res) => res.json({ ...(await backupOverview()), confirmWith: confirmWith(req.authType) })));
router.get('/export/:collection', authorize(P.DATA_BACKUP), h(async (req, res) => res.json(await exportPage(req.params.collection, Math.max(0, Number(req.query.skip) || 0)))));

router.post('/restore/start', authorize(P.DATA_BACKUP), h(async (req, res) => {
  await restoreStart({ user: req.user, authType: req.authType, firebase: req.firebase, password: req.body?.password, reauthToken: req.body?.reauthToken, confirm: req.body?.confirm, collections: req.body?.collections });
  res.json({ ok: true });
}));
router.post('/restore/chunk', authorize(P.DATA_BACKUP), h(async (req, res) => res.json(await restoreChunk({ collection: req.body?.collection, docs: req.body?.docs }))));
router.post('/restore/finish', authorize(P.DATA_BACKUP), h(async (req, res) => {
  await restoreFinish({ user: req.user, counts: req.body?.counts || {}, userIds: req.body?.userIds });
  res.json({ ok: true });
}));

// delete only chosen parts (same identity check as clearing everything)
router.get('/delete-options', authorize(P.DATA_BACKUP), h(async (req, res) => res.json({ parts: await deleteOptions(), confirmWith: confirmWith(req.authType) })));
router.post('/delete', authorize(P.DATA_BACKUP), h(async (req, res) => res.json({ deleted: await deleteParts({ user: req.user, authType: req.authType, firebase: req.firebase, password: req.body?.password, reauthToken: req.body?.reauthToken, confirm: req.body?.confirm, parts: req.body?.parts }) })));

router.post('/clear', authorize(P.DATA_BACKUP), h(async (req, res) => res.json({ deleted: await clearAllData({ user: req.user, authType: req.authType, firebase: req.firebase, password: req.body?.password, reauthToken: req.body?.reauthToken, confirm: req.body?.confirm }) })));

export default router;
