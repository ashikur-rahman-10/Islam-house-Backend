import { bookValues } from '../services/auditValues.js';
import { itemCosts } from '../services/costService.js';
import { Router } from 'express';
import { hasPermission, P } from '../config/permissions.js';
import { getCollections } from '../config/db.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize, requireSuperAdmin } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { bookImportSchema, createBookSchema, discountSchema, updateBookSchema } from '../validators/schemas.js';
import * as books from '../services/bookService.js';
import * as offers from '../services/offerService.js';
import { ObjectId } from 'mongodb';
import { importBooks } from '../services/bookImportService.js';
import { logAudit, logAuditMany } from '../services/auditService.js';
import { revalidate } from '../middleware/cache.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';
import { AppError } from '../utils/AppError.js';

const router = Router();

// ---- public storefront ----
router.get('/', revalidate, h(async (req, res) => res.json(await books.listBooks(req.query))));
// today's prices for the items in a shopping cart or POS bill (never cached: the API default is no-store)
router.get('/prices', h(async (req, res) => res.json(await books.currentPrices(String(req.query.ids || '')))));
router.get('/pos-prices', requireAuth, authorize(P.POS_SELL), h(async (req, res) => res.json(await books.currentPrices(String(req.query.ids || ''), { staff: true }))));
router.get('/bestsellers', revalidate, h(async (_req, res) => res.json(await books.bestsellers())));

// ---- staff (declared before /:slug) ----
// the cost shown at the POS: only for people allowed to see cost and profit
const withCost = async (user, items) => {
  if (!hasPermission(user, P.PROFIT_VIEW)) return items;
  const rows = await getCollections().books.find({ _id: { $in: items.map((i) => i._id) } }, { projection: { purchaseCost: 1 } }).toArray();
  const costs = await itemCosts(rows);
  return items.map((i) => ({ ...i, costPrice: costs.get(String(i._id)) || 0 }));
};

router.get('/manage', requireAuth, authorize(P.BOOKS_VIEW), h(async (req, res) => {
  const list = await books.listBooks(req.query, { staff: true });
  res.json({ ...list, items: await withCost(req.user, list.items) });
}));
router.get('/lookup', requireAuth, authorize(P.POS_SELL, P.BOOKS_VIEW), h(async (req, res) => {
  if (!req.query.code) throw new AppError(400, 'code is required');
  res.json((await withCost(req.user, [await books.lookupByCode(String(req.query.code).trim())]))[0]);
}));

// discount on many items at once
router.get('/discounts', requireAuth, authorize(P.BOOKS_MANAGE), h(async (req, res) => res.json({ items: await offers.discountList() })));
router.post('/discounts', requireAuth, authorize(P.BOOKS_MANAGE), validate(discountSchema), h(async (req, res) => {
  const { ids, all, remove, type, value, name, endsOn } = req.body;
  const chosen = ids?.map((id) => new ObjectId(id));
  const result = remove ? await offers.removeDiscount({ ids: chosen, all }) : await offers.applyDiscount({ ids: chosen, all, type, value, name, endsOn });
  const { changed = [], ...summary } = result;
  const action = remove ? 'book.discount_removed' : 'book.discount_applied';
  const olds = await bookValues(changed.map((x) => x.before));
  const news = await bookValues(changed.map((x) => x.after));
  await logAuditMany(req.user._id, changed.map((x, i) => ({ action, entityType: 'book', entityId: x.before._id, label: x.after.title, full: { before: olds[i], after: news[i] } })));
  res.json(summary);
}));

router.get('/:slug', revalidate, h(async (req, res) => res.json(await books.getBySlug(req.params.slug))));

router.post('/', requireAuth, authorize(P.BOOKS_MANAGE), validate(createBookSchema), h(async (req, res) => {
  const book = await books.createBook(req.body);
  await logAudit({ actorId: req.user._id, action: 'book.created', entityType: 'book', entityId: book._id, label: book.title, full: { before: null, after: (await bookValues([book]))[0] } });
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
  const [was, now] = await bookValues([before, after]);
  if (JSON.stringify(was) !== JSON.stringify(now)) await logAudit({ actorId: req.user._id, action: 'book.updated', entityType: 'book', entityId: before._id, label: after.title, full: { before: was, after: now } });
  res.json(after);
}));

// archive / deactivate / restore - history is preserved, nothing is deleted
const lifecycle = (action, status, perm) => router.post(`/:id/${action}`, requireAuth, authorize(perm), h(async (req, res) => {
  const { before, after, unchanged } = await books.setBookStatus(toObjectId(req.params.id), status);
  if (!unchanged) {
    const [was, now] = await bookValues([before, after]);
    await logAudit({ actorId: req.user._id, action: `book.${action}`, entityType: 'book', entityId: before._id, label: after.title, full: { before: was, after: now } });
  }
  res.json(after);
}));
lifecycle('archive', 'archived', P.BOOKS_ARCHIVE);
lifecycle('deactivate', 'inactive', P.BOOKS_ARCHIVE);
lifecycle('restore', 'active', P.BOOKS_ARCHIVE);

export default router;
