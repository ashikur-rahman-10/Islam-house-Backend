import { P } from './permissions.js';

// The 14 cards of the dashboard. A card shows only when the person has one of its permissions
// AND (if a Super Admin / Admin narrowed it for that person) the card is on their allowed list.
export const DASH_CARDS = [
  { id: 'stockValue', group: 'overall', label: 'Stock product value', needs: [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL] },
  { id: 'customerDue', group: 'overall', label: 'Customer due', needs: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'profitMonth', group: 'overall', label: 'Current month profit', needs: [P.PROFIT_VIEW] },
  { id: 'vendorDue', group: 'overall', label: 'Vendor due', needs: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'stockCount', group: 'overall', label: 'Stock item count', needs: [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW] },
  { id: 'lowStock', group: 'overall', label: 'Low stock item', needs: [P.REPORTS_INVENTORY, P.REPORTS_FINANCIAL, P.STOCK_VIEW] },
  { id: 'sold', group: 'daily', label: "Today's sold products", needs: [P.REPORTS_SALES, P.REPORTS_FINANCIAL] },
  { id: 'transactions', group: 'daily', label: 'Daily transaction', needs: [P.REPORTS_FINANCIAL, P.PAYMENTS_VIEW] },
  { id: 'expenses', group: 'daily', label: 'Expenses', needs: [P.REPORTS_FINANCIAL, P.EXPENSES_VIEW] },
  { id: 'profit', group: 'daily', label: 'Profit', needs: [P.PROFIT_VIEW] },
  { id: 'net', group: 'daily', label: 'Net sell', needs: [P.REPORTS_SALES, P.REPORTS_FINANCIAL] },
  { id: 'ret', group: 'daily', label: 'Selling return amount', needs: [P.REPORTS_SALES, P.REPORTS_FINANCIAL] },
  { id: 'profitLoss', group: 'daily', label: 'Profit / Loss', needs: [P.PROFIT_VIEW] },
  { id: 'cash', group: 'daily', label: "Today's closing cash amount", needs: [P.REPORTS_CASHBANK, P.REPORTS_FINANCIAL] },
];
export const DASH_CARD_IDS = DASH_CARDS.map((c) => c.id);

/** user.dashboardCards: null/missing = automatic (everything the permissions allow); a list = only those cards (still limited by permissions) */
export const cardOn = (user, id) => !Array.isArray(user?.dashboardCards) || user.dashboardCards.includes(id);
