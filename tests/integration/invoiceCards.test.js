// "Full paid at sale" and "Due collected" must never count the same money.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('invoice list cards', { skip, timeout: 120000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_cards_${Date.now()}`;
  const db = await import('../../config/db.js');
  const { createAllIndexes } = await import('../../scripts/createIndexes.js');
  await db.connectDB();
  await createAllIndexes();
  const C = db.getCollections();
  const { listInvoices } = await import('../../services/invoiceService.js');
  try {
    const day = (d, time = '06:00:00') => new Date(`2026-12-${d}T${time}Z`);
    let n = 0;
    // pays: [amount, when, extra]
    const make = async (name, soldAt, total, pays, extra = {}) => {
      const paid = pays.filter((p) => !p[2]?.isReversed && p[2]?.verificationStatus !== 'pending').reduce((s, p) => s + p[0], 0);
      const due = Math.max(0, total - (extra.returnedAmount || 0) - paid);
      const { insertedId } = await C.sales.insertOne({ invoiceNumber: name, finalizedAt: soldAt, grandTotal: total, paidAmount: paid, dueAmount: due, paymentStatus: due ? 'partial' : 'paid', ...extra });
      for (const [amount, receivedAt, more] of pays) {
        n += 1;
        await C.payments.insertOne({ paymentNumber: `P${n}`, idempotencyKey: `k${n}`, invoiceId: insertedId, paymentType: 'collection', verificationStatus: 'verified', amount, receivedAt, ...more });
      }
    };
    await make('CASH', day(28), 100, [[100, day(28)]]); // paid at the counter
    await make('LATER', day(28), 135, [[135, day(28, '09:00:00'), { dueCollection: true }]]); // the INV-26-006 case
    await make('PART', day(28), 300, [[100, day(28)], [200, day(28, '08:00:00')]]); // older record without the mark
    await make('OLD', day(20), 500, [[500, day(28), { dueCollection: true }]]); // an earlier day's due
    await make('RETURN', day(28), 200, [[100, day(28)]], { returnedAmount: 100 }); // due cleared by a return, not by money
    await make('BKASH', day(28), 70, [[70, day(28), { verificationStatus: 'pending' }]]); // not verified yet
    await make('UNDONE', day(28), 90, [[90, day(28, '07:00:00'), { dueCollection: true, isReversed: true }]]);
    await make('ONLINE', day(28), 60, [[60, day(27)]]); // order paid before the invoice was made

    const user = { _id: new (await import('mongodb')).ObjectId(), role: 'super_admin' };
    const get = async (view) => (await listInvoices({ from: '2026-12-28', to: '2026-12-28', view, limit: '50' }, user));
    const paid = await get('paid');
    const collected = await get('collected');
    assert.deepEqual(paid.items.map((i) => i.invoiceNumber).sort(), ['CASH', 'ONLINE']);
    assert.deepEqual(collected.items.map((i) => i.invoiceNumber).sort(), ['LATER', 'OLD', 'PART']);
    assert.equal(paid.summary.paidAmount, 160);
    assert.equal(collected.summary.collectedAmount, 135 + 200 + 500);

    // partly paid: paid something, still owes something
    await make('HALF', day(28), 1000, [[400, day(28)]]);
    await make('NOTHING', day(28), 1000, []);
    const partial = await get('partial');
    assert.deepEqual(partial.items.map((i) => i.invoiceNumber), ['HALF']);
    assert.deepEqual([partial.summary.partialAmount, partial.summary.partialDue], [400, 600]);
  } finally {
    await db.getDb().dropDatabase();
    await db.closeDB();
  }
});
