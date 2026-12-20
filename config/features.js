// Feature registry. A flag is added HERE only when the module behind it is implemented and tested,
// because a toggle for something that does not exist (or is half done) is a promise we cannot keep.
//
//   requires:  other flags that must be ON for this one to be ON
//   usage:     optional async () => number of live records depending on it (drives the confirmation step)
//   gates:     human note on what the backend refuses when it is off
export const FEATURES = {
  reportExports: {
    label: 'Report exports (Excel)', default: true, requires: [],
    description: 'Excel download buttons on reports.', gates: 'GET /api/reports/*?format=xlsx',
  },
  advancedReports: {
    label: 'Advanced reports', default: true, requires: [],
    description: 'Profit trend, best/slow-moving items, sales by creator/publisher/category/employee, due aging, account reconciliation.',
    gates: 'GET /api/reports/trend, books-performance, dimension, aging, reconciliation',
  },
  purchases: {
    label: 'Purchases (stock in)', default: false, requires: [],
    description: 'The purchase order page: create purchases from a supplier, receive stock into batches, cancel. Off for now: Suppliers and vendor payments keep working without it.', gates: '/api/purchases (orders, receive, cancel)',
  },
  quotations: {
    label: 'Quotations', default: false, requires: [],
    description: 'Create, approve, print and convert price quotations. No stock is touched until a quotation becomes an invoice.', gates: '/api/quotations',
  },
  quotationReservation: {
    label: 'Quotation stock reservation', default: false, requires: ['quotations'],
    description: 'Lets an authorized person hold stock for an approved quotation until its valid-until date. Turning it off releases every active reservation.', gates: 'POST /api/quotations/:id/reserve',
  },
  wholesale: {
    label: 'Wholesale / reseller prices', default: false, requires: [],
    description: 'A wholesale price list for POS and quotations (needs a wholesale price on each item).', gates: 'priceList=wholesale',
  },
  banners: {
    label: 'Storefront banners', default: false, requires: [],
    description: 'Manage the home page slider with images, text banners, schedule and mobile images.', gates: '/api/banners (admin)',
  },
};

// Never switchable. Shown on the screen so nobody wonders why there is no toggle.
export const ALWAYS_ON = [
  'Authentication and sign-in',
  'Server-side permission checks',
  'Audit logging',
  'Financial data integrity (immutable invoices, payment history, idempotency)',
];

export const featureKeys = (registry = FEATURES) => Object.keys(registry);

// stored = { key: boolean } saved in settings. Unknown keys are dropped; missing keys use the default.
export function resolveFlags(stored = {}, registry = FEATURES) {
  return Object.fromEntries(Object.entries(registry).map(([k, f]) => [k, typeof stored?.[k] === 'boolean' ? stored[k] : f.default]));
}

export const isEnabled = (flags, key, registry = FEATURES) => {
  if (!registry[key]) return false;
  const all = resolveFlags(flags, registry);
  return all[key] && registry[key].requires.every((r) => all[r]);
};

/**
 * changes = { key: boolean }; usage = { key: number } (live records that rely on the feature).
 * Returns { ok, errors[], needsConfirm[], next } - next is the full resulting flag map.
 */
export function planFeatureChange({ current, changes, usage = {}, registry = FEATURES }) {
  const errors = [];
  const needsConfirm = [];
  const before = resolveFlags(current, registry);
  for (const [k, v] of Object.entries(changes || {})) {
    if (!registry[k]) errors.push(`Unknown feature: ${k}`);
    else if (typeof v !== 'boolean') errors.push(`${k} must be true or false`);
  }
  if (errors.length) return { ok: false, errors, needsConfirm, next: before };

  const next = { ...before, ...changes };
  for (const [k, f] of Object.entries(registry)) {
    if (next[k] && before[k] === next[k] && !(k in changes)) continue;
    if (next[k]) {
      const off = f.requires.filter((r) => !next[r]);
      if (off.length) errors.push(`Turn on ${off.map((r) => registry[r].label).join(', ')} before ${f.label}`);
    }
  }
  for (const [k, v] of Object.entries(changes)) {
    if (v === false && before[k]) {
      const dependents = Object.entries(registry).filter(([dk, d]) => next[dk] && d.requires.includes(k)).map(([, d]) => d.label);
      if (dependents.length) errors.push(`${registry[k].label} is needed by ${dependents.join(', ')}. Turn those off first`);
      if ((usage[k] || 0) > 0) needsConfirm.push({ key: k, label: registry[k].label, records: usage[k] });
    }
  }
  return { ok: errors.length === 0, errors, needsConfirm, next };
}
