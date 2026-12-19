import { P, hasPermission } from './permissions.js';

// How long after an invoice is made a person may still edit it. Chosen per employee (Super Admin sets it).
export const EDIT_WINDOWS = ['always', '30m', '6h', '1d', 'same_day'];
export const DEFAULT_EDIT_WINDOW = '30m'; // used when someone was given the permission but no time yet: the safest choice
const MS = { '30m': 30 * 60 * 1000, '6h': 6 * 60 * 60 * 1000, '1d': 24 * 60 * 60 * 1000 };
const DAY = 24 * 60 * 60 * 1000;
export const WINDOW_LABEL = { always: 'at any time', '30m': 'within 30 minutes', '6h': 'within 6 hours', '1d': 'within 1 day (24 hours)', same_day: 'only on the day the invoice was made' };

const dhakaDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date(d)); // YYYY-MM-DD

/** Last moment this window allows editing an invoice made at `madeAt`; null = no limit */
export function editDeadline(window, madeAt) {
  const w = EDIT_WINDOWS.includes(window) ? window : DEFAULT_EDIT_WINDOW;
  if (w === 'always') return null;
  const t = new Date(madeAt).getTime();
  if (w === 'same_day') return new Date(Date.parse(`${dhakaDay(t)}T00:00:00+06:00`) + DAY); // Dhaka has no daylight saving
  return new Date(t + MS[w]);
}

export const windowOf = (user) => (user?.role === 'super_admin' ? 'always' : EDIT_WINDOWS.includes(user?.invoiceEditWindow) ? user.invoiceEditWindow : DEFAULT_EDIT_WINDOW);

/** Pure rule: may this user edit this invoice right now? */
export function checkInvoiceEdit({ user, sale, now = new Date() }) {
  if (!hasPermission(user, P.INVOICES_EDIT)) return { ok: false, status: 403, error: 'You do not have permission to edit invoices' };
  if (!hasPermission(user, P.SALES_VIEW_ALL) && String(sale.salesExecutiveId) !== String(user._id)) {
    return { ok: false, status: 403, error: 'You can only edit your own invoices' };
  }
  const w = windowOf(user);
  const until = editDeadline(w, sale.finalizedAt || sale.createdAt);
  if (until && now.getTime() > until.getTime()) {
    return { ok: false, status: 403, error: `The time to edit this invoice is over (you may edit ${WINDOW_LABEL[w]})`, until };
  }
  return { ok: true, until };
}
