import { Router } from 'express';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize, requireSuperAdmin } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { bookImportSchema, createBookSchema, updateBookSchema } from '../validators/schemas.js';
import * as books from '../services/bookService.js';
import { importBooks } from '../services/bookImportService.js';
import { logAudit } from '../services/auditService.js';
import { publicCache } from '../middleware/cache.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();

// ---- public storefront ----
router.get('/', publicCache(30), h(async (req, res) => res.json(await books.listBooks(req.query))));
router.get('/bestsellers', publicCache(300), h(async (_req, res) => res.json(await books.bestsellers())));

// ---- staff (declared before /:slug) ----
router.get('/manage', requireAuth, authorize(P.BOOKS_VIEW), h(async (req, res) => {
  res.json(await books.listBooks(req.query, { staff: true }));
}));
router.get('/lookup', requireAuth, authorize(P.POS_SELL, P.BOOKS_VIEW), h(async (req, res) => {
  if (!req.query.code) throw new AppError(400, 'code is required');
  res.json(await books.lookupByCode(String(req.query.code).trim()));
}));

router.get('/:slug', publicCache(30), h(async (req, res) => res.json(await books.getBySlug(req.params.slug))));

router.post('/', requireAuth, authorize(P.BOOKS_MANAGE), validate(createBookSchema), h(async (req, res) => {
  const book = await books.createBook(req.body);
  await logAudit({ actorId: req.user._id, action: 'book.created', entityType: 'book', entityId: book._id, after: { title: book.title, sku: book.sku, sellingPrice: book.sellingPrice } });
  res.status(201).json(book);
}));

// Excel bulk entry (Super Admin only). commit=false only previews; nothing is written.
router.post('/import', requireAuth, authorize(P.BOOKS_MANAGE), requireSuperAdmin, validate(bookImportSchema), h(async (req, res) => {
  const buffer = Buffer.from(req.body.file.replace(/^data:[^,]*,/, ''), 'base64');
  const result = await importBooks(buffer, { commit: !!req.body.commit, publish: req.body.publish ?? true });
  if (result.summary.created) await logAudit({ actorId: req.user._id, action: 'book.bulk_imported', entityType: 'book', after: result.summary });
  res.status(result.summary.created ? 201 : 200).json(result);
}));

router.patch('/:id', requireAuth, authorize(P.BOOKS_MANAGE), validate(updateBookSchema), h(async (req, res) => {
  const { before, after } = await books.updateBook(toObjectId(req.params.id), req.body);
  const pick = (b) => ({ sellingPrice: b.sellingPrice, salePrice: b.salePrice, purchaseCost: b.purchaseCost, isPublished: b.isPublished });
  await logAudit({ actorId: req.user._id, action: 'book.updated', entityType: 'book', entityId: before._id, before: pick(before), after: pick(after) });
  res.json(after);
}));

// archive / deactivate / restore - history is preserved, nothing is deleted
const lifecycle = (action, status, perm) => router.post(`/:id/${action}`, requireAuth, authorize(perm), h(async (req, res) => {
  const { before, after, unchanged } = await books.setBookStatus(toObjectId(req.params.id), status);
  if (!unchanged) await logAudit({ actorId: req.user._id, action: `book.${action}`, entityType: 'book', entityId: before._id, before: { status: before.status || 'active', isPublished: before.isPublished }, after: { status: after.status, isPublished: after.isPublished } });
  res.json(after);
}));
lifecycle('archive', 'archived', P.BOOKS_ARCHIVE);
lifecycle('deactivate', 'inactive', P.BOOKS_ARCHIVE);
lifecycle('restore', 'active', P.BOOKS_ARCHIVE);

export default router;
