import { getCollections, runInTransaction } from '../config/db.js';
import { P, hasPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { withIdempotency } from '../utils/idempotency.js';
import { paging, scopedKey } from '../utils/helpers.js';
import { dhakaRange } from '../utils/dateRange.js';
import { round2 } from './financeMath.js';
import { nextNumber } from './counterService.js';
import { recordMoney, resolveAccount } from './accountService.js';
import { logAudit } from './auditService.js';

export async function createExpense({ user, body }) {
  const { expenses } = getCollections();
  const key = scopedKey(user, body.requestId);
  const kind = body.kind || 'expense';
  // money the owner takes out of the business: sensitive, so only Admin / Super Admin may record it
  if (kind === 'owner_withdrawal' && !hasPermission(user, P.SETTINGS_MANAGE)) {
    throw new AppError(403, 'Only an Admin or Super Admin can record owner withdrawals');
  }
  const { doc, duplicate } = await withIdempotency(expenses, key, () => runInTransaction(async (session) => {
    const account = await resolveAccount(body.paymentMethod, body.accountId, { session });
    const { number } = await nextNumber('expense', 'EXP', { session });
    const now = new Date();
    const e = {
      expenseNumber: number, kind, category: kind === 'owner_withdrawal' ? 'owner_withdrawal' : body.category, description: body.description, amount: round2(body.amount),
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
    const e = await expenses.findOneAndUpdate({ _id: expenseId, status: 'posted' }, { $set: { status: 'voided', voidedAt: new Date(), voidReason: reason } }, { session, returnDocument: 'after' });
    if (!e) throw new AppError(409, 'Expense not found or already voided');
    await recordMoney({ accountId: e.accountId, direction: 'in', amount: e.amount, transactionType: e.kind === 'owner_withdrawal' ? 'owner_withdrawal_void' : 'expense_void', referenceType: 'expenseVoid', referenceId: e._id, userId: user._id, session });
    await logAudit({ actorId: user._id, action: 'expense.voided', entityType: 'expense', entityId: e._id, before: { status: 'posted', amount: e.amount }, after: { status: 'voided' }, reason }, { session });
    return e;
  });
}

export async function listExpenses(q) {
  const { expenses } = getCollections();
  const { page, limit, skip } = paging(q);
  const filter = {};
  if (q.category) filter.category = q.category;
  if (q.status) filter.status = q.status;
  if (q.kind === 'owner_withdrawal') filter.kind = 'owner_withdrawal';
  if (q.kind === 'expense') filter.kind = { $ne: 'owner_withdrawal' };
  if (q.from && q.to) { const { start, end } = dhakaRange(q.from, q.to); filter.expenseDate = { $gte: start, $lt: end }; }
  const [items, total, sums] = await Promise.all([
    expenses.find(filter).sort({ expenseDate: -1 }).skip(skip).limit(limit).toArray(),
    expenses.countDocuments(filter),
    expenses.aggregate([{ $match: { ...filter, status: 'posted' } }, { $group: { _id: { $ifNull: ['$kind', 'expense'] }, total: { $sum: '$amount' } } }]).toArray(),
  ]);
  const by = Object.fromEntries(sums.map((x) => [x._id, x.total]));
  return { items, total, page, pages: Math.ceil(total / limit), postedTotal: round2(by.expense || 0), ownerWithdrawalsTotal: round2(by.owner_withdrawal || 0) };
}
