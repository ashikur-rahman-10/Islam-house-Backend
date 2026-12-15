import { getCollections, runInTransaction } from '../config/db.js';
import { employeeSnapshot } from '../config/employeeAuth.js';
import { AppError } from '../utils/AppError.js';
import { escapeRegex, sha256 } from '../utils/helpers.js';
import { normalizePhone } from '../utils/phone.js';
import { round2 } from './financeMath.js';
import { parseRows } from './migrationParse.js';
import { nextNumber } from './counterService.js';
import { createCustomer } from './customerService.js';
import { logAudit } from './auditService.js';

/**
 * Moving data from the old software. Three kinds of rows, all checked first (preview) and saved only if every row is fine:
 *  - customer_dues:     what each customer still owes. Saved as an "opening due" (an invoice with no items and no sale date),
 *                       so it can be collected like any due, but it is NOT counted as sales or profit.
 *  - supplier_balances: what we owe a supplier/vendor (+) or what they owe us / we paid in advance (-). Replaces the opening balance.
 *  - sales_history:     total sales of past months, kept only for the statement and comparisons.
 */
export async function importData({ user, type, rows, dryRun = false }) {
  const { ok, errors } = parseRows(type, rows);
  const { customers, suppliers, sales, historicalSales, migrationImports } = getCollections();
  const hash = sha256(JSON.stringify([type, ok]));
  const earlier = await migrationImports.findOne({ type, hash });
  const preview = [];

  if (errors.length) return { saved: false, rows: ok.length, errors, preview };
  if (earlier && !dryRun) throw new AppError(409, `This exact data was already moved on ${earlier.createdAt.toLocaleDateString('en-GB')}. Moving it again would count everything twice.`);

  const run = async (session) => {
    for (const r of ok) {
      if (type === 'customer_dues') {
        const found = await customers.findOne({ phoneNormalized: normalizePhone(r.phone), name: new RegExp(`^${escapeRegex(r.name)}$`, 'i') }, { session });
        preview.push({ name: r.name, phone: r.phone, amount: r.due, result: found ? 'Existing customer: due added' : 'New customer will be created' });
        if (dryRun) continue;
        const customer = found || (await createCustomer({ name: r.name, phone: r.phone, address: r.address }, { session }));
        const { number } = await nextNumber('opening-due', 'OPEN', { session });
        const now = new Date();
        await sales.insertOne({
          invoiceNumber: number, orderId: null, customerId: customer._id, customerType: 'registered',
          customerSnapshot: { name: customer.name, phone: customer.phone, address: r.address },
          saleChannel: 'opening', source: 'opening', status: 'finalized', items: [],
          subtotal: r.due, discountTotal: 0, shippingFee: 0, taxAmount: 0, grandTotal: r.due,
          paidAmount: 0, refundedAmount: 0, returnedAmount: 0, dueAmount: r.due, paymentStatus: 'unpaid',
          note: r.note || 'Due from the old software', openingDate: r.date ? new Date(`${r.date}T12:00:00+06:00`) : now,
          finalizedAt: null, // no sale date on purpose: opening dues are never counted as sales, cost or profit
          createdBy: user._id, employeeSnapshot: employeeSnapshot(user), salesExecutiveId: user._id, createdAt: now,
        }, { session });
      } else if (type === 'supplier_balances') {
        const found = await suppliers.findOne({ name: new RegExp(`^${escapeRegex(r.name)}$`, 'i') }, { session });
        preview.push({ name: r.name, phone: r.phone, amount: r.balance, result: found ? `Existing supplier: balance changes from ${found.openingBalance || 0} to ${r.balance}` : 'New supplier will be created' });
        if (dryRun) continue;
        if (found) {
          await suppliers.updateOne({ _id: found._id }, { $set: { openingBalance: r.balance } }, { session });
          await logAudit({ actorId: user._id, action: 'supplier.opening_balance', entityType: 'supplier', entityId: found._id, before: { openingBalance: found.openingBalance || 0 }, after: { openingBalance: r.balance }, reason: 'Moved from old software' }, { session });
        } else {
          await suppliers.insertOne({ name: r.name, phone: r.phone, address: '', openingBalance: r.balance, status: 'active', createdAt: new Date() }, { session });
        }
      } else {
        const found = await historicalSales.findOne({ month: r.month }, { session });
        preview.push({ name: r.month, phone: '', amount: r.amount, result: found ? `Replaces ${found.amount}` : 'New month' });
        if (dryRun) continue;
        await historicalSales.updateOne({ month: r.month }, { $set: { amount: r.amount, note: r.note, updatedBy: user._id, updatedAt: new Date() }, $setOnInsert: { createdAt: new Date() } }, { upsert: true, session });
      }
    }
    if (!dryRun) {
      await migrationImports.insertOne({ type, hash, rowCount: ok.length, by: user._id, createdAt: new Date() }, { session });
      await logAudit({ actorId: user._id, action: 'migration.imported', entityType: 'migration', entityId: null, after: { type, rows: ok.length } }, { session });
    }
  };
  if (dryRun) await run(undefined); else await runInTransaction(run);
  return { saved: !dryRun, rows: ok.length, errors: [], preview };
}

/** Change one supplier's opening balance later (a mistake in the old figure). Always audited with a reason. */
export async function setSupplierOpening({ user, supplierId, balance, reason }) {
  const { suppliers } = getCollections();
  const s = await suppliers.findOne({ _id: supplierId });
  if (!s) throw new AppError(404, 'Supplier not found');
  await suppliers.updateOne({ _id: supplierId }, { $set: { openingBalance: round2(balance) } });
  await logAudit({ actorId: user._id, action: 'supplier.opening_balance', entityType: 'supplier', entityId: supplierId, before: { openingBalance: s.openingBalance || 0 }, after: { openingBalance: round2(balance) }, reason });
  return { ok: true };
}

export async function listOpeningDues() {
  const rows = await getCollections().sales.find({ saleChannel: 'opening' }, { projection: { items: 0 } }).sort({ createdAt: -1 }).limit(500).toArray();
  return { items: rows };
}

/** A wrong opening due can be cancelled while nothing has been collected on it. */
export async function cancelOpeningDue({ user, id, reason }) {
  const { sales } = getCollections();
  const r = await sales.findOneAndUpdate(
    { _id: id, saleChannel: 'opening', status: 'finalized', paidAmount: 0 },
    { $set: { status: 'cancelled', dueAmount: 0, paymentStatus: 'cancelled', cancelReason: reason, cancelledAt: new Date() } }, { returnDocument: 'after' },
  );
  if (!r) throw new AppError(409, 'Only an opening due with no payment on it can be cancelled');
  await logAudit({ actorId: user._id, action: 'opening_due.cancelled', entityType: 'sale', entityId: id, reason });
  return r;
}

export async function listHistory() {
  return { items: await getCollections().historicalSales.find({}).sort({ month: -1 }).toArray() };
}
