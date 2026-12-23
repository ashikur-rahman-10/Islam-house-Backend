import { P, hasPermission } from './permissions.js';

// The dashboard is a board of widgets each person arranges: number cards and charts/lists.
// The card ids are the ones dashboardSummaryService returns; what a card shows is still decided there by permission.
export const CARD_WIDGETS = [
  'stockValue', 'customerDue', 'profitMonth', 'vendorDue', 'stockCount', 'lowStock',
  'sold', 'transactions', 'expenses', 'profit', 'net', 'returns', 'profitLoss', 'closingCash',
];

const SALES = [P.REPORTS_SALES, P.REPORTS_FINANCIAL];
export const CHART_WIDGETS = [
  { id: 'salesTrend', needs: SALES },
  { id: 'salesExpense', needs: [P.REPORTS_FINANCIAL] },
  { id: 'topBooks', needs: SALES },
  { id: 'salesSource', needs: SALES },
  { id: 'expenseMix', needs: [P.REPORTS_FINANCIAL, P.EXPENSES_VIEW] },
  { id: 'topDues', needs: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'lowStockList', needs: [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW] },
  { id: 'recentInvoices', needs: [P.SALES_VIEW_ALL] },
  { id: 'pendingOrders', needs: [P.ORDERS_MANAGE] },
];

export const allowedCharts = (user) => CHART_WIDGETS.filter((w) => w.needs.some((p) => hasPermission(user, p))).map((w) => w.id);

const KNOWN = new Set([...CARD_WIDGETS, ...CHART_WIDGETS.map((w) => w.id)]);
/** Known ids only, no repeats, order kept. An empty board is a real choice. null = back to the default board. */
export const sanitizeBoard = (ids) => (Array.isArray(ids) ? [...new Set(ids)].filter((id) => KNOWN.has(id)) : null);
