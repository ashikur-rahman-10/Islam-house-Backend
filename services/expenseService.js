import { getCollections, runInTransaction } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { paging, scopedKey } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { recordMoney, resolveAccount } from './accountService.js';
import { toObjectId } from '../utils/objectId.js';
import { logAudit } from './auditService.js';
import { getSettings } from './settingsService.js';
import { DEFAULT_EXPENSE_CATEGORIES, EXPENSE_CATEGORY_DOC, normalizeCategory } from '../config/expenseCategories.js';

export async function listCategories(user) {
  const { settings } = getCollections();
  const doc = await settings.findOne({ _id: EXPENSE_CATEGORY_DOC });
  const s = await getSettings();
  return {
    categories: [...new Set([...DEFAULT_EXPENSE_CATEGORIES.filter((c) => !(doc?.removed || []).includes(c)), ...(doc?.categories || [])])],
    canAdd: hasPermission(user, P.EXPENSE_CATEGORIES),
    canRename: hasPermission(user, P.EXPENSE_CATEGORY_EDIT),
    ownerWithdrawalEnabled: s.expense?.ownerWithdrawalEnabled !== false,
  };
}

export async function addCategory({ user, name }) {
  const value = normalizeCategory(name);
  if (!value) throw new AppError(400, 'Category name must be 2-30 characters');
  const { categories } = await listCategories(user);
  if (categories.includes(value)) throw new AppError(409, 'This category already exists');
  await getCollections().settings.updateOne({ _id: EXPENSE_CATEGORY_DOC }, { $addToSet: { categories: value }, $set: { updatedAt: new Date() } }, { upsert: true });
  await logAudit({ actorId: user._id, action: 'expense.category_added', entityType: 'expense_category', after: { name: value } });
  return { name: value };
}

/** Corrects a category name; expenses already written under the old name move with it. merge = join an existing one. */
export async function renameCategory({ user, from, to, merge = false }) {
  const oldName = normalizeCategory(from);
  const value = normalizeCategory(to);
  if (!value || value === 'owner_withdrawal') throw new AppError(400, 'Category name must be 2-30 characters');
  const { categories } = await listCategories(user);
  if (!categories.includes(oldName)) throw new AppError(404, 'That category no longer exists');
  if (value === oldName) throw new AppError(400, 'The name has not changed');
  if (categories.includes(value) && !merge) throw new AppError(409, `"${value}" already exists`);
  return runInTransaction(async (session) => {
    const { settings, expenses } = getCollections();
    const doc = await settings.findOne({ _id: EXPENSE_CATEGORY_DOC }, { session });
    const custom = new Set((doc?.categories || []).filter((c) => c !== oldName));
    const removed = new Set((doc?.removed || []).filter((c) => c !== value));
    if (DEFAULT_EXPENSE_CATEGORIES.includes(oldName)) removed.add(oldName);
    if (!DEFAULT_EXPENSE_CATEGORIES.includes(value)) custom.add(value);
    await settings.updateOne({ _id: EXPENSE_CATEGORY_DOC }, { $set: { categories: [...custom], removed: [...removed], updatedAt: new Date() } }, { upsert: true, session });
    const moved = (await expenses.updateMany({ category: oldName }, { $set: { category: value, updatedAt: new Date() } }, { session })).modifiedCount;
    await logAudit({ actorId: user._id, action: 'expense.category_renamed', entityType: 'expense_category', before: { name: oldName }, after: { name: value, expenses: moved } }, { session });
    return { name: value, moved };
  });
}

export async function createExpense({ user, body }) {
  const { expenses } = getCollections();
  const key = scopedKey(user, body.requestId);
  const kind = body.kind || 'expense';
  // money the owner takes out of the business: sensitive, so only Admin / Super Admin may record it
  if (kind === 'owner_withdrawal' && !hasPermission(user, P.SETTINGS_MANAGE)) {
    throw new AppError(403, 'Only an Admin or Super Admin can record owner withdrawals');
  }
  if (kind === 'owner_withdrawal' && (await getSettings()).expense?.ownerWithdrawalEnabled === false) {
    throw new AppError(403, 'Owner withdrawals are turned off in Settings');
  }
  if (kind !== 'owner_withdrawal') {
    const known = (await listCategories(user)).categories;
    if (!known.includes(String(body.category || '').toLowerCase())) throw new AppError(400, 'Choose one of the listed categories');
  }
  const { doc, duplicate } = await withIdempotency(expenses, key, () => runInTransaction(async (session) => {
    const account = await resolveAccount(body.paymentMethod, body.accountId, { session });
    const { number } = await nextNumber('expense', 'EXP', { session });
    const now = new Date();
    const e = {
      expenseNumber: number, kind, category: kind === 'owner_withdrawal' ? 'owner_withdrawal' : String(body.category).toLowerCase(), description: body.description, amount: round2(body.amount),
      paymentMethod: body.paymentMethod, accountId: account._id, expenseDate: body.expenseDate || now,
      reference: body.reference || '', status: 'posted', createdBy: user._id, createdAt: now, ...(key && { idempotencyKey: key }),
    };
    const { insertedId } = await expenses.insertOne(e, { session });
    e._id = insertedId;
    await recordMoney({ accountId: account._id, direction: 'out', amount: e.amount, transactionType: kind === 'owner_withdrawal' ? 'owner_withdrawal' : 'expense', referenceType: 'expense', referenceId: insertedId, userId: user._id, session, date: e.expenseDate });
    if (kind === 'owner_withdrawal') {
      await logAudit({ actorId: user._id, action: 'owner.withdrawal', entityType: 'expense', entityId: insertedId, after: { amount: e.amount, method: e.paymentMethod, expenseNumber: number } }, { session });
    }
    return e;
  }));
  return { expense: doc, duplicate };
}

/** Expenses are never deleted: voiding posts an offsetting money movement and is audited */
export async function voidExpense({ user, expenseId, reason }) {
  const { expenses } = getCollections();
  return runInTransaction(async (session) => {
    const e = await expenses.findOneAndUpdate({ _id: expenseId, status: 'posted' }, { $set: { status: 'voided', voidedAt: new Date(), voidedBy: user._id, voidReason: reason } }, { session, returnDocument: 'after' });
    if (!e) throw new AppError(409, 'Expense not found or already voided');
    await recordMoney({ accountId: e.accountId, direction: 'in', amount: e.amount, transactionType: e.kind === 'owner_withdrawal' ? 'owner_withdrawal_void' : 'expense_void', referenceType: 'expenseVoid', referenceId: e._id, userId: user._id, session });
    await logAudit({ actorId: user._id, action: 'expense.voided', entityType: 'expense', entityId: e._id, before: { status: 'posted', amount: e.amount }, after: { status: 'voided' }, reason }, { session });
    return e;
  });
}

async function nameMap(ids) {
  const uniq = [...new Set(ids.filter(Boolean).map(String))];
  if (!uniq.length) return new Map();
  const rows = await getCollections().users.find({ _id: { $in: uniq.map((x) => toObjectId(x)) } }, { projection: { name: 1 } }).toArray();
  return new Map(rows.map((u) => [String(u._id), u.name]));
}

/** One expense with who recorded it, when, from which account, and who voided it */
export async function getExpense(id) {
  const { expenses, accounts } = getCollections();
  const e = await expenses.findOne({ _id: id });
  if (!e) throw new AppError(404, 'Expense not found');
  const names = await nameMap([e.createdBy, e.voidedBy]);
  const acc = e.accountId ? await accounts.findOne({ _id: e.accountId }, { projection: { name: 1, accountName: 1, label: 1, type: 1, provider: 1 } }) : null;
  return { ...e, createdByName: names.get(String(e.createdBy)) || '', voidedByName: names.get(String(e.voidedBy)) || '', accountName: acc ? (acc.name || acc.accountName || acc.label || [acc.provider, acc.type].filter(Boolean).join(' ')) : '' };
}

export async function listExpenses(q) {
  const { expenses } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = {};
  if (q.category) filter.category = q.category;
  if (q.status) filter.status = q.status;
  if (q.kind === 'owner_withdrawal') filter.kind = 'owner_withdrawal';
  if (q.kind === 'expense') filter.kind = { $ne: 'owner_withdrawal' };
  if (q.q) { const rx = new RegExp(String(q.q).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); filter.$or = [{ expenseNumber: rx }, { description: rx }, { reference: rx }]; }
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.expenseDate = { $gte: start, $lt: end }; }
  const [items, total, sums] = await Promise.all([
    expenses.find(filter).sort({ expenseDate: -1 }).skip(skip).limit(limit).toArray(),
    expenses.countDocuments(filter),
    expenses.aggregate([{ $match: { ...filter, status: 'posted' } }, { $group: { _id: { $ifNull: ['$kind', 'expense'] }, total: { $sum: '$amount' } } }]).toArray(),
  ]);
  const by = Object.fromEntries(sums.map((x) => [x._id, x.total]));
  const names = await nameMap(items.flatMap((e) => [e.createdBy, e.voidedBy]));
  return { items: items.map((e) => ({ ...e, createdByName: names.get(String(e.createdBy)) || '', voidedByName: names.get(String(e.voidedBy)) || '' })), total, page, pages: Math.ceil(total / limit), postedTotal: round2(by.expense || 0), ownerWithdrawalsTotal: round2(by.owner_withdrawal || 0) };
}
