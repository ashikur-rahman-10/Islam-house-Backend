import { P, hasPermission } from './permissions.js';

// Each widget needs ANY ONE of its permissions. Money from different sources is never mixed:
// "sales" are counted by invoice date, "collections" by the day the payment was received.
export const WIDGETS = [
  { id: 'salesToday', label: "Today's net sales (by invoice date)", any: [P.REPORTS_SALES, P.REPORTS_FINANCIAL] },
  { id: 'collectionsToday', label: "Today's collections (by payment date)", any: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'expensesToday', label: "Today's expenses", any: [P.REPORTS_FINANCIAL, P.EXPENSES_VIEW] },
  { id: 'salesMonth', label: 'Net sales (by invoice date)', any: [P.REPORTS_SALES, P.REPORTS_FINANCIAL] },
  { id: 'profitMonth', label: 'Operating profit', any: [P.PROFIT_VIEW] },
  { id: 'customerDue', label: 'Customer due', any: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'supplierDue', label: 'Owed to suppliers', any: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'lowStock', label: 'Low-stock items', any: [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW] },
  { id: 'cashBank', label: 'Cash and bank balances', any: [P.REPORTS_CASHBANK] },
  { id: 'mySalesToday', label: 'My sales today', any: [P.REPORTS_OWN_SALES] },
];

export const allowedWidgets = (user) => WIDGETS.filter((w) => w.any.some((p) => hasPermission(user, p)));

/** Keeps only widgets the person may see, no duplicates, in the order given. Empty/invalid -> everything allowed. */
export function sanitizeLayout(user, ids) {
  const allowed = allowedWidgets(user).map((w) => w.id);
  const picked = [...new Set(Array.isArray(ids) ? ids : [])].filter((id) => allowed.includes(id));
  return picked.length ? picked : allowed;
}
