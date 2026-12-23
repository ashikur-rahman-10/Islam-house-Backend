import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { ensureAccounts } from './defaultsService.js';

export const PAYMENT_METHODS = ['cash', 'bank', 'bkash', 'rocket', 'nagad'];

const matcher = (method) => {
  if (method === 'cash') return { type: 'cash' };
  if (method === 'bank') return { type: 'bank' };
  return { type: 'mobile_financial_service', provider: method };
};

/** Account the money lands in: the one the cashier chose, else the default for that method */
export async function resolveAccount(method, accountId, { session } = {}) {
  const { accounts } = getCollections();
  const find = () => (accountId
    ? accounts.findOne({ _id: accountId, status: 'active' }, { session })
    : accounts.findOne({ ...matcher(method), status: 'active' }, { session, sort: { createdAt: 1 } }));
  let acc = await find();
  if (!acc && !accountId) {
    await ensureAccounts({ session });
    acc = await find();
  }
  if (!acc) throw new AppError(400, `No active account for payment method "${method}". Create one under Accounts.`);
  if (accountId) {
    const m = matcher(method);
    if (acc.type !== m.type || (m.provider && acc.provider !== m.provider)) {
      throw new AppError(400, 'Selected account does not match the payment method');
    }
  }
  return acc;
}

export async function balances() {
  const { accounts, financialTransactions } = getCollections();
  const sums = await financialTransactions.aggregate([
    { $group: { _id: '$accountId', in: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', 0] } }, out: { $sum: { $cond: [{ $eq: ['$direction', 'out'] }, '$amount', 0] } } } },
  ]).toArray();
  const m = new Map(sums.map((s) => [String(s._id), s]));
  const list = await accounts.find({}).sort({ createdAt: 1 }).toArray();
  return list.map((a) => {
    const s = m.get(String(a._id)) || { in: 0, out: 0 };
    return { ...a, totalIn: s.in, totalOut: s.out, balance: Math.round((a.openingBalance + s.in - s.out) * 100) / 100 };
  });
}

export async function recordMoney({ accountId, direction, amount, transactionType, referenceType, referenceId, userId, session, date = new Date() }) {
  await getCollections().financialTransactions.insertOne(
    { accountId, direction, amount, transactionType, referenceType, referenceId, transactionDate: date, createdBy: userId, createdAt: new Date() },
    { session },
  );
}
