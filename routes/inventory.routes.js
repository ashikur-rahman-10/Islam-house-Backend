import { lastCosts } from '../services/costService.js';
import { Router } from 'express';
import { getCollections } from '../config/db.js';
import { P } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { adjustmentSchema, bulkStockSchema } from '../validators/schemas.js';
import { listBooks } from '../services/bookService.js';
import { lowStock, stockListFiltered, stockSummary } from '../services/inventoryService.js';
import { stockStatus } from '../config/stockStatus.js';
import { addStockBulk, adjustStock, checkConsistency, listBatches } from '../services/batchService.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { dhakaRange } from '../utils/dateRange.js';
import { paging } from '../utils/helpers.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth, authorize(P.STOCK_VIEW));

router.get('/summary', h(async (_req, res) => res.json(await stockSummary())));
router.get('/', h(async (req, res) => {
  if (['low', 'out', 'ok'].includes(req.query.stock)) return res.json(await stockListFiltered(req.query));
  const list = await listBooks(req.query, { staff: true });
  res.json({ ...list, items: list.items.map((i) => ({ ...i, stockStatus: stockStatus(i.available, i.reorderLevel) })) });
}));
router.get('/low-stock', h(async (_req, res) => res.json(await lowStock())));

router.get('/movements', h(async (req, res) => {
  const { stockMovements } = getCollections();
  const { page, limit, skip } = paging(req.query, 50);
  const f = {};
  if (req.query.bookId) f.bookId = toObjectId(req.query.bookId, 'bookId');
  if (req.query.type) f.type = req.query.type;
  if (req.query.from && req.query.to) { const { start, end } = dhakaRange(req.query.from, req.query.to); f.createdAt = { $gte: start, $lt: end }; }
  const [items, total, sums] = await Promise.all([
    stockMovements.aggregate([
      { $match: f }, { $sort: { createdAt: -1 } }, { $skip: skip }, { $limit: limit },
      { $lookup: { from: 'books', localField: 'bookId', foreignField: '_id', as: 'b', pipeline: [{ $project: { title: 1, sku: 1 } }] } },
      { $lookup: { from: 'users', localField: 'createdBy', foreignField: '_id', as: 'u', pipeline: [{ $project: { name: 1 } }] } },
      { $addFields: { book: { $first: '$b' }, by: { $first: '$u.name' } } }, { $project: { b: 0, u: 0 } },
    ]).toArray(),
    stockMovements.countDocuments(f),
    // pieces per kind for the same filter, so the page can show "Added / Damaged / Gifted / Sold" at the top
    stockMovements.aggregate([{ $match: f }, { $group: { _id: '$type', qty: { $sum: { $abs: '$quantityChange' } } } }]).toArray(),
  ]);
  res.json({ items, total, page, pages: Math.ceil(total / limit), totals: Object.fromEntries(sums.map((x) => [x._id, x.qty])) });
}));

router.get('/batches', h(async (req, res) => {
  const q = { ...req.query };
  if (q.bookId) q.bookId = toObjectId(q.bookId, 'bookId');
  res.json(await listBatches(q));
}));
// aggregate stock must equal the sum of its batches; an empty list means consistent
router.get('/consistency', h(async (_req, res) => res.json({ problems: await checkConsistency() })));

// Corrections are new movements (never edits/deletes of history); increases create a costed batch
// the cost of last time, to pre-fill the forms that add stock
router.get('/last-costs', authorize(P.STOCK_ADJUST, P.PURCHASES_MANAGE), h(async (req, res) => res.json(await lastCosts(req.query.ids))));

router.post('/adjustments', authorize(P.STOCK_ADJUST), validate(adjustmentSchema), h(async (req, res) => {
  res.status(201).json(await adjustStock({ ...req.body, user: req.user }));
}));

router.post('/bulk-add', authorize(P.STOCK_ADJUST), validate(bulkStockSchema), h(async (req, res) => {
  res.status(201).json(await addStockBulk({ ...req.body, user: req.user }));
}));

export default router;
