import { Router } from 'express';
import { P, STAFF_ROLES, hasPermission } from '../config/permissions.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { rangeQuery } from '../validators/schemas.js';
import * as rep from '../services/reportService.js';
import { reportToXlsx } from '../services/excelService.js';
import { resolveSalesScope, employeeFilter, redactKeys } from '../config/reportScope.js';
import { dashboardFor, saveLayout } from '../services/dashboardService.js';
import { dashboardSummary } from '../services/dashboardSummaryService.js';
import { dashboardCharts } from '../services/dashboardChartsService.js';
import { allowedCharts, sanitizeBoard } from '../config/dashboardBoard.js';
import { getCollections } from '../config/db.js';
import { requireFeature } from '../middleware/requireFeature.js';
import { featureEnabled } from '../services/featureService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth);

// JSON by default; add ?format=xlsx for an Excel download
const send = (title, build) => h(async (req, res) => {
  if (req.query.format === 'xlsx' && !(await featureEnabled('reportExports'))) throw new AppError(403, 'This feature is turned off');
  let data = await build(req);
  if (!hasPermission(req.user, P.PROFIT_VIEW)) data = redactKeys(data); // cost / profit figures are their own permission
  if (req.query.format === 'xlsx') {
    const buf = await reportToXlsx(title, data);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${title.replace(/\W+/g, '-').toLowerCase()}.xlsx"`);
    return res.send(Buffer.from(buf));
  }
  res.json(data);
});

router.get('/dashboard', authorize(P.REPORTS_FINANCIAL), send('Dashboard', () => rep.dashboard().then((d) => ({ summary: d, tables: {}, notes: [] }))));

// Who may see whose sales is decided here: own / team / all employees / overall business
const teamIds = async (user) => (user.teamId ? (await getCollections().users.find({ teamId: user.teamId }, { projection: { _id: 1 } }).toArray()).map((u) => u._id) : []);
const scopedEmployees = async (req) => {
  const scope = resolveSalesScope(req.user);
  const f = employeeFilter({ scope, user: req.user, requested: req.query.employeeId ? toObjectId(req.query.employeeId) : undefined, teamMemberIds: scope === 'team' ? await teamIds(req.user) : [] });
  if (!f.ok) throw new AppError(f.status, f.error);
  return f.employeeIds;
};

router.get('/scope', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_TEAM_SALES, P.REPORTS_OWN_SALES), h(async (req, res) => res.json({ scope: resolveSalesScope(req.user) })));
// who can be picked in the sales report's employee filter (never more than the person's scope allows)
router.get('/sales-people', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_TEAM_SALES, P.REPORTS_OWN_SALES), h(async (req, res) => {
  const scope = resolveSalesScope(req.user);
  const filter = scope === 'own' ? { _id: req.user._id } : scope === 'team' ? { _id: { $in: await teamIds(req.user) } } : { role: { $in: STAFF_ROLES } };
  const people = await getCollections().users.find(filter, { projection: { name: 1 } }).sort({ name: 1 }).toArray();
  res.json({ scope, people });
}));
router.get('/sales', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_TEAM_SALES, P.REPORTS_OWN_SALES), validate(rangeQuery),
  send('Sales report', async (req) => rep.salesReport(req.query, { employeeId: await scopedEmployees(req) })));

// Configurable dashboard: each widget is computed only when this person may see it
router.get('/dashboard-widgets', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_OWN_SALES, P.PAYMENTS_VIEW, P.EXPENSES_VIEW, P.STOCK_VIEW, P.REPORTS_INVENTORY, P.PROFIT_VIEW, P.REPORTS_CASHBANK), h(async (req, res) => {
  const ok = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const from = ok(req.query.from); const to = ok(req.query.to);
  if (from && to && from > to) throw new AppError(400, '"From" date must not be after "To" date');
  res.json(await dashboardFor(req.user, { from, to }));
}));
// The card dashboard: six overall cards + eight cards for one day, each with a small summary for the click-to-open popup
router.get('/dashboard-summary', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_OWN_SALES, P.PAYMENTS_VIEW, P.EXPENSES_VIEW, P.STOCK_VIEW, P.REPORTS_INVENTORY, P.PROFIT_VIEW, P.REPORTS_CASHBANK), h(async (req, res) => {
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
  res.json(await dashboardSummary(req.user, { date }));
}));
// The person's own board (which widgets, in which order) and the chart data for the widgets on it
const DASH = [P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_OWN_SALES, P.PAYMENTS_VIEW, P.EXPENSES_VIEW, P.STOCK_VIEW, P.REPORTS_INVENTORY, P.PROFIT_VIEW, P.REPORTS_CASHBANK];
router.get('/dashboard-board', authorize(...DASH), h(async (req, res) => {
  const me = await getCollections().users.findOne({ _id: req.user._id }, { projection: { dashboardBoard: 1 } });
  res.json({ board: sanitizeBoard(me?.dashboardBoard), charts: allowedCharts(req.user) });
}));
router.put('/dashboard-board', authorize(...DASH), h(async (req, res) => {
  const board = sanitizeBoard(req.body?.board);
  await getCollections().users.updateOne({ _id: req.user._id }, board ? { $set: { dashboardBoard: board } } : { $unset: { dashboardBoard: '' } });
  res.json({ board });
}));
router.get('/dashboard-charts', authorize(...DASH), h(async (req, res) => {
  const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',').slice(0, 30) : [];
  const days = [7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30;
  let data = await dashboardCharts(req.user, { ids, days });
  if (!hasPermission(req.user, P.PROFIT_VIEW)) data = redactKeys(data);
  res.json(data);
}));

router.put('/dashboard-layout', authorize(P.REPORTS_FINANCIAL, P.REPORTS_SALES, P.REPORTS_OWN_SALES, P.PAYMENTS_VIEW, P.EXPENSES_VIEW, P.STOCK_VIEW, P.REPORTS_INVENTORY, P.PROFIT_VIEW, P.REPORTS_CASHBANK), h(async (req, res) => {
  const layout = await saveLayout(req.user, req.body?.layout);
  res.json({ layout });
}));

router.get('/collections', authorize(P.REPORTS_FINANCIAL), validate(rangeQuery), send('Collections report', (req) => rep.collectionsReport(req.query)));
router.get('/dues', authorize(P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW), send('Dues report', () => rep.duesReport()));
router.get('/expiry', authorize(P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW), send('Expiry report', (req) => rep.expiryReport(req.query)));
router.get('/stock-mix', authorize(P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW), validate(rangeQuery), send('Stock mix', (req) => rep.stockMix(req.query)));
router.get('/stock', authorize(P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL), send('Stock report', () => rep.stockReport()));
router.get('/expenses', authorize(P.REPORTS_FINANCIAL, P.EXPENSES_VIEW), validate(rangeQuery), send('Expenses report', (req) => rep.expensesReport(req.query)));
router.get('/trend', requireFeature('advancedReports'), authorize(P.PROFIT_VIEW), validate(rangeQuery), send('Profit trend', (req) => rep.trendReport(req.query)));
router.get('/books-performance', requireFeature('advancedReports'), authorize(P.REPORTS_SALES, P.REPORTS_FINANCIAL), validate(rangeQuery), send('Best and slow-moving books', (req) => rep.booksPerformance(req.query)));
router.get('/dimension', requireFeature('advancedReports'), authorize(P.REPORTS_SALES, P.REPORTS_FINANCIAL), validate(rangeQuery), send('Sales by group', (req) => rep.dimensionReport(req.query)));
router.get('/aging', requireFeature('advancedReports'), authorize(P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW), send('Customer due aging', () => rep.agingReport()));
router.get('/reconciliation', requireFeature('advancedReports'), authorize(P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW), validate(rangeQuery), send('Account reconciliation', (req) => rep.reconciliationReport(req.query)));
router.get('/statement', authorize(P.PROFIT_VIEW), validate(rangeQuery), send('Income and expense statement', (req) => rep.statement(req.query)));
router.get('/profit-loss', authorize(P.PROFIT_VIEW), validate(rangeQuery), send('Profit and loss', (req) => rep.profitLoss(req.query)));

export default router;
