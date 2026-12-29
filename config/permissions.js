// Single source of truth for roles and permissions.
// Enforced in backend middleware (authorize.js) - never rely on hiding UI only.

export const ROLES = {
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  MANAGER: 'manager',
  CASHIER: 'cashier',
  STAFF: 'staff',
  SALES_EXECUTIVE: 'sales_executive',
  ACCOUNTANT: 'accountant',
  WAREHOUSE_MANAGER: 'warehouse_manager',
  CUSTOMER: 'customer',
};

export const STAFF_ROLES = [
  ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.MANAGER, ROLES.CASHIER, ROLES.STAFF,
  ROLES.SALES_EXECUTIVE, ROLES.ACCOUNTANT, ROLES.WAREHOUSE_MANAGER,
];
export const PRIVILEGED_ROLES = [ROLES.SUPER_ADMIN, ROLES.ADMIN];

export const P = {
  SETTINGS_VIEW: 'settings.view',
  SETTINGS_MANAGE: 'settings.manage',
  EMPLOYEES_MANAGE: 'employees.manage',
  BOOKS_VIEW: 'books.view',
  BOOKS_MANAGE: 'books.manage',
  POS_SELL: 'pos.sell',
  SALES_VIEW_OWN: 'sales.viewOwn',
  SALES_VIEW_ALL: 'sales.viewAll',
  PAYMENTS_COLLECT: 'payments.collect',
  PAYMENTS_COLLECT_OWN: 'payments.collectOwn',
  PAYMENTS_VIEW: 'payments.view',
  EXPENSES_MANAGE: 'expenses.manage',
  EXPENSES_VIEW: 'expenses.view',
  EXPENSE_CATEGORY_EDIT: 'expenses.categories.edit',
  PROFIT_VIEW: 'profit.view',
  STOCK_VIEW: 'stock.view',
  STOCK_ADJUST: 'stock.adjust',
  PURCHASES_MANAGE: 'purchases.manage',
  ORDERS_MANAGE: 'orders.manage',
  REPORTS_OWN_SALES: 'reports.ownSales',
  REPORTS_SALES: 'reports.sales',
  REPORTS_FINANCIAL: 'reports.financial',
  REPORTS_INVENTORY: 'reports.inventory',
  AUDIT_VIEW: 'audit.view',
  AUDIT_VIEW_LIMITED: 'audit.viewLimited',
  BOOKS_ARCHIVE: 'books.archive',
  CUSTOMERS_EDIT: 'customers.edit',
  DISCOUNTS_APPLY: 'discounts.apply',
  DISCOUNTS_APPROVE: 'discounts.approve',
  FEATURES_MANAGE: 'features.manage',
  ROLES_MANAGE: 'roles.manage',
  QUOTATIONS_CREATE: 'quotations.create',
  QUOTATIONS_VIEW_ALL: 'quotations.viewAll',
  QUOTATIONS_APPROVE: 'quotations.approve',
  QUOTATIONS_CONVERT: 'quotations.convert',
  PRICING_WHOLESALE: 'pricing.wholesale',
  PRICING_OVERRIDE: 'pricing.override',
  BANNERS_MANAGE: 'banners.manage',
  QUOTATIONS_RESERVE: 'quotations.reserve',
  REPORTS_TEAM_SALES: 'reports.teamSales',
  REPORTS_CASHBANK: 'reports.cashBank',
  INVOICES_EDIT: 'invoices.edit',
  EXPENSE_CATEGORIES: 'expenses.categories',
  SUPPLIERS_VIEW: 'suppliers.view',
  SUPPLIERS_ADD: 'suppliers.add',
  SUPPLIERS_EDIT: 'suppliers.edit',
  SUPPLIER_PAYMENTS_VIEW: 'supplierPayments.view',
  SUPPLIER_PAYMENTS_ADD: 'supplierPayments.add',
  DATA_BACKUP: 'data.backup',
};

const ALL = '*';

export const ROLE_PERMISSIONS = {
  [ROLES.SUPER_ADMIN]: [ALL],
  [ROLES.ADMIN]: [
    P.SETTINGS_VIEW, P.SETTINGS_MANAGE, P.EMPLOYEES_MANAGE,
    P.BOOKS_VIEW, P.BOOKS_MANAGE, P.POS_SELL,
    P.SALES_VIEW_ALL, P.SALES_VIEW_OWN,
    P.PAYMENTS_COLLECT, P.PAYMENTS_VIEW,
    P.EXPENSES_MANAGE, P.EXPENSES_VIEW, P.EXPENSE_CATEGORIES, P.PROFIT_VIEW,
    P.SUPPLIERS_VIEW, P.SUPPLIERS_ADD, P.SUPPLIERS_EDIT, P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD,
    P.STOCK_VIEW, P.STOCK_ADJUST, P.PURCHASES_MANAGE, P.ORDERS_MANAGE,
    P.REPORTS_SALES, P.REPORTS_FINANCIAL, P.REPORTS_INVENTORY,
    P.AUDIT_VIEW, P.BOOKS_ARCHIVE, P.CUSTOMERS_EDIT, P.DISCOUNTS_APPLY, P.DISCOUNTS_APPROVE,
    P.QUOTATIONS_CREATE, P.QUOTATIONS_VIEW_ALL, P.QUOTATIONS_APPROVE, P.QUOTATIONS_CONVERT, P.QUOTATIONS_RESERVE, P.PRICING_WHOLESALE, P.PRICING_OVERRIDE, P.BANNERS_MANAGE, P.REPORTS_TEAM_SALES, P.REPORTS_CASHBANK,
  ],
  // Daily operations. No settings, no employee management, no profit / cash-bank figures unless granted.
  [ROLES.MANAGER]: [
    P.BOOKS_VIEW, P.BOOKS_MANAGE, P.BOOKS_ARCHIVE, P.POS_SELL,
    P.SALES_VIEW_ALL, P.SALES_VIEW_OWN, P.PAYMENTS_COLLECT, P.PAYMENTS_VIEW, P.EXPENSES_VIEW,
    P.STOCK_VIEW, P.STOCK_ADJUST, P.PURCHASES_MANAGE, P.ORDERS_MANAGE,
    P.REPORTS_SALES, P.REPORTS_TEAM_SALES, P.REPORTS_OWN_SALES, P.REPORTS_INVENTORY,
    P.CUSTOMERS_EDIT, P.DISCOUNTS_APPLY,
    P.QUOTATIONS_CREATE, P.QUOTATIONS_VIEW_ALL, P.QUOTATIONS_APPROVE, P.QUOTATIONS_CONVERT, P.QUOTATIONS_RESERVE,
    P.AUDIT_VIEW_LIMITED,
    P.SUPPLIERS_VIEW, P.SUPPLIERS_ADD, P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD,
  ],
  // POS counter. Returns/refunds and collecting other people's payments need payments.collect, which Super Admin can grant per person.
  [ROLES.CASHIER]: [
    P.BOOKS_VIEW, P.POS_SELL, P.SALES_VIEW_OWN,
    P.PAYMENTS_COLLECT_OWN, P.REPORTS_OWN_SALES, P.DISCOUNTS_APPLY,
    P.QUOTATIONS_CREATE, P.QUOTATIONS_CONVERT,
  ],
  // Minimal: can look things up. Everything else is granted one by one.
  [ROLES.STAFF]: [P.BOOKS_VIEW],
  [ROLES.SALES_EXECUTIVE]: [
    P.BOOKS_VIEW, P.POS_SELL, P.SALES_VIEW_OWN,
    P.PAYMENTS_COLLECT_OWN, P.REPORTS_OWN_SALES, P.DISCOUNTS_APPLY,
    P.QUOTATIONS_CREATE, P.QUOTATIONS_CONVERT,
  ],
  [ROLES.ACCOUNTANT]: [
    P.BOOKS_VIEW, P.SALES_VIEW_ALL,
    P.PAYMENTS_COLLECT, P.PAYMENTS_VIEW,
    P.EXPENSES_MANAGE, P.EXPENSES_VIEW, P.PROFIT_VIEW,
    P.SUPPLIERS_VIEW, P.SUPPLIER_PAYMENTS_VIEW, P.SUPPLIER_PAYMENTS_ADD,
    P.STOCK_VIEW, P.REPORTS_SALES, P.REPORTS_FINANCIAL, P.REPORTS_CASHBANK,
    P.AUDIT_VIEW_LIMITED,
  ],
  [ROLES.WAREHOUSE_MANAGER]: [
    P.BOOKS_VIEW, P.STOCK_VIEW, P.STOCK_ADJUST, P.SUPPLIERS_VIEW,
    P.PURCHASES_MANAGE, P.REPORTS_INVENTORY,
    P.AUDIT_VIEW_LIMITED,
  ],
  [ROLES.CUSTOMER]: [],
};

// effective = (role permissions + extra grants) - per-employee denials. Super Admin ('*') can never be reduced.
export function getEffectivePermissions(user) {
  const base = ROLE_PERMISSIONS[user?.role] || [];
  if (base.includes(ALL)) return [ALL];
  const denied = new Set(user?.deniedPermissions || []);
  return [...new Set([...base, ...(user?.permissions || [])])].filter((p) => !denied.has(p));
}

export function hasPermission(user, permission) {
  const perms = getEffectivePermissions(user);
  return perms.includes(ALL) || perms.includes(permission);
}

export const hasAnyPermission = (user, permissions) =>
  permissions.some((p) => hasPermission(user, p));

// ---------------------------------------------------------------------------------------------
// Permission catalog (grouped for the checkbox editor), role templates and privilege-escalation rules.
// Keys that gate nothing yet are NOT listed here: a checkbox must never promise protection that does not exist.
// ---------------------------------------------------------------------------------------------
export const PERMISSION_CATALOG = [
  { id: 'catalog', label: 'Products & catalog', permissions: [
    [P.BOOKS_VIEW, 'View products'], [P.BOOKS_MANAGE, 'Create / edit products and catalog entries'], [P.BOOKS_ARCHIVE, 'Archive and restore products'], [P.BANNERS_MANAGE, 'Manage storefront banners'],
  ] },
  { id: 'inventory', label: 'Inventory & purchases', permissions: [
    [P.STOCK_VIEW, 'View stock'], [P.STOCK_ADJUST, 'Adjust stock / record damage'], [P.PURCHASES_MANAGE, 'Manage purchases and suppliers'],
  ] },
  { id: 'sales', label: 'Sales, POS & orders', permissions: [
    [P.POS_SELL, 'Use POS'], [P.SALES_VIEW_OWN, 'View own sales'], [P.SALES_VIEW_ALL, 'View all sales'], [P.ORDERS_MANAGE, 'Manage online orders'],
    [P.DISCOUNTS_APPLY, 'Give discounts (within the limit)'], [P.DISCOUNTS_APPROVE, 'Approve discounts above the limit'],
    [P.PRICING_WHOLESALE, 'Sell at wholesale prices'], [P.PRICING_OVERRIDE, 'Change a price on a POS sale (also needs Settings → "Allow changing a price")'],
    [P.INVOICES_EDIT, 'Edit invoices (time limit is chosen per person)'],
    [P.QUOTATIONS_CREATE, 'Create and edit own quotations'], [P.QUOTATIONS_VIEW_ALL, 'See everyone\'s quotations'],
    [P.QUOTATIONS_APPROVE, 'Approve quotations'], [P.QUOTATIONS_CONVERT, 'Convert accepted quotations to invoices'], [P.QUOTATIONS_RESERVE, 'Reserve / release stock for a quotation'],
  ] },
  { id: 'suppliers', label: 'Suppliers & vendor payments', permissions: [
    [P.SUPPLIERS_VIEW, 'View suppliers and their payment history'], [P.SUPPLIERS_ADD, 'Add new suppliers'], [P.SUPPLIERS_EDIT, 'Edit supplier name and details'],
    [P.SUPPLIER_PAYMENTS_ADD, 'Add vendor payments (with discount)'], [P.SUPPLIER_PAYMENTS_VIEW, 'View and print vendor payment history'],
  ] },
  { id: 'customers', label: 'Customers', permissions: [[P.CUSTOMERS_EDIT, 'Edit customer profiles']] },
  { id: 'payments', label: 'Payments & expenses', permissions: [
    [P.PAYMENTS_COLLECT, 'Collect any payment'], [P.PAYMENTS_COLLECT_OWN, 'Collect payments on own sales'], [P.PAYMENTS_VIEW, 'View payments and accounts'],
    [P.EXPENSES_VIEW, 'View expenses'], [P.EXPENSES_MANAGE, 'Record and void expenses'], [P.EXPENSE_CATEGORIES, 'Add new expense categories'], [P.EXPENSE_CATEGORY_EDIT, 'Correct the name of expense categories'],
  ] },
  { id: 'reports', label: 'Reports', permissions: [
    [P.REPORTS_OWN_SALES, 'Own sales report'], [P.REPORTS_TEAM_SALES, 'Team sales reports'], [P.REPORTS_SALES, 'All-employee sales reports'], [P.REPORTS_CASHBANK, 'See cash and bank balances'], [P.REPORTS_FINANCIAL, 'Financial reports'],
    [P.REPORTS_INVENTORY, 'Inventory reports'], [P.PROFIT_VIEW, 'See profit and cost figures'],
  ] },
  { id: 'admin', label: 'Administration', permissions: [
    [P.EMPLOYEES_MANAGE, 'Manage employees and their permissions'], [P.SETTINGS_VIEW, 'View settings'], [P.SETTINGS_MANAGE, 'Change settings'],
    [P.DATA_BACKUP, 'Back up, restore and clear all data (Super Admin only)'],
    [P.AUDIT_VIEW, 'Full audit report'], [P.AUDIT_VIEW_LIMITED, 'Audit report of own actions only'],
  ] },
].map((g) => ({ ...g, permissions: g.permissions.map(([key, label]) => ({ key, label })) }));

export const ALL_ASSIGNABLE = PERMISSION_CATALOG.flatMap((g) => g.permissions.map((p) => p.key));

// Only a Super Admin may hold/grant these, however the request is built.
export const SUPER_ONLY_PERMISSIONS = [P.FEATURES_MANAGE, P.ROLES_MANAGE, P.EMPLOYEES_MANAGE, P.SETTINGS_MANAGE, P.DATA_BACKUP];

// Presets shown in the permission editor: exactly these four. (Super Admin = every permission, so only a Super Admin can apply it in full.)
const PRESET_ROLES = [
  [ROLES.SUPER_ADMIN, 'Super Admin'], [ROLES.ADMIN, 'Admin'], [ROLES.MANAGER, 'Manager'], [ROLES.SALES_EXECUTIVE, 'Sales Executive'],
];
export const BUILT_IN_TEMPLATES = PRESET_ROLES.map(([role, name]) => ({
  id: `builtin:${role}`, name, builtIn: true, role,
  permissions: role === ROLES.SUPER_ADMIN ? [...ALL_ASSIGNABLE] : ROLE_PERMISSIONS[role].filter((p) => ALL_ASSIGNABLE.includes(p)),
}));

// What the editor sends is the full desired list. Store it as extras/denials relative to the role.
export function deriveOverrides(role, desired) {
  const base = (ROLE_PERMISSIONS[role] || []).filter((p) => p !== ALL);
  const want = new Set(desired);
  return {
    permissions: [...want].filter((p) => !base.includes(p)),
    deniedPermissions: base.filter((p) => !want.has(p)),
  };
}

/**
 * Decides whether `actor` may set `target`'s permissions to `desired`.
 * Returns { ok: true, added, removed } or { ok: false, status, error }.
 */
export function checkPermissionGrant({ actor, target, desired }) {
  const fail = (status, error) => ({ ok: false, status, error });
  if (!Array.isArray(desired)) return fail(400, 'permissions must be a list');
  const unknown = desired.filter((p) => !ALL_ASSIGNABLE.includes(p));
  if (unknown.length) return fail(400, `Unknown permission: ${unknown[0]}`);
  if (String(actor._id) === String(target._id)) return fail(403, 'You cannot change your own permissions');
  const actorIsSuper = actor.role === ROLES.SUPER_ADMIN;
  if (target.role === ROLES.SUPER_ADMIN) return fail(400, 'Super Admin always has every permission');
  if (PRIVILEGED_ROLES.includes(target.role) && !actorIsSuper) return fail(403, 'Only Super Admin can change an Admin\'s permissions');
  const current = getEffectivePermissions(target);
  const want = [...new Set(desired)];
  const added = want.filter((p) => !current.includes(p));
  const removed = current.filter((p) => !want.includes(p));
  for (const p of added) {
    if (SUPER_ONLY_PERMISSIONS.includes(p) && !actorIsSuper) return fail(403, `Only Super Admin can grant ${p}`);
    if (!hasPermission(actor, p)) return fail(403, `You cannot grant ${p} because you do not have it`);
  }
  return { ok: true, added, removed };
}

// Permissions that make an account powerful enough to deserve an audit entry of their own
export const SENSITIVE_PERMISSIONS = [
  P.EMPLOYEES_MANAGE, P.SETTINGS_MANAGE, P.FEATURES_MANAGE, P.ROLES_MANAGE, P.PROFIT_VIEW, P.STOCK_ADJUST,
  P.EXPENSES_MANAGE, P.PAYMENTS_COLLECT, P.REPORTS_FINANCIAL, P.BOOKS_ARCHIVE, P.DISCOUNTS_APPROVE, P.CUSTOMERS_EDIT, P.REPORTS_CASHBANK, P.QUOTATIONS_RESERVE, P.PRICING_OVERRIDE, P.QUOTATIONS_APPROVE, P.INVOICES_EDIT, P.EXPENSE_CATEGORIES, P.EXPENSE_CATEGORY_EDIT, P.SUPPLIER_PAYMENTS_ADD, P.SUPPLIERS_EDIT,
];
