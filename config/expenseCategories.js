// Expense categories: these are always there; people with "Add new expense categories" can add more (stored in the settings collection).
export const DEFAULT_EXPENSE_CATEGORIES = ['rent', 'salary', 'utilities', 'transport', 'printing', 'marketing', 'packaging', 'maintenance', 'other'];
export const EXPENSE_CATEGORY_DOC = 'expense-categories';

/** "  Office  Tea " -> "office tea". Returns null when the name is not usable. */
export function normalizeCategory(name) {
  const v = String(name ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (v.length < 2 || v.length > 30) return null;
  if (v === 'owner_withdrawal' || v === 'owner withdrawal') return null; // reserved for the withdrawal type
  return v;
}
