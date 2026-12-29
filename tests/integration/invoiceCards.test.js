// The three cards on the invoice list must add up to the money received in the chosen dates.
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
    const later = { dueCollection: true };
    let n = 0;
    const pay = async (invoiceId, amount, receivedAt, more = {}) => {
      n += 1;
      await C.payments.insertOne({ paymentNumber: `P${n}`, idempotencyKey: `k${n}`, invoiceId, method: 'cash', paymentType: 'collection', verificationStatus: 'verified', amount, receivedAt, ...more });
    };
    // pays: [amount, when, extra]
    const make = async (name, soldAt, total, pays, extra = {}) => {
      const paid = pays.filter((p) => !p[2]?.isReversed && p[2]?.verificationStatus !== 'pending').reduce((s, p) => s + p[0], 0);
      const due = Math.max(0, total - (extra.returnedAmount || 0) - paid);
      const { insertedId } = await C.sales.insertOne({ invoiceNumber: name, finalizedAt: soldAt, grandTotal: total, paidAmount: paid, dueAmount: due, paymentStatus: due ? 'partial' : 'paid', ...extra });
      for (const p of pays) await pay(insertedId, ...p);
    };
    await make('CASH', day(28), 100, [[100, day(28)]]);
    await make('LATER', day(28), 135, [[135, day(28, '09:00:00'), later]]); // fully due at the counter
    await make('SAMEDAY', day(28), 500, [[300, day(28)], [200, day(28, '12:00:00'), later]]);
    await make('SAMEDAY-PART', day(28), 500, [[300, day(28)], [100, day(28, '12:00:00'), later]]);
    await make('NEXTDAY', day(27), 500, [[300, day(27)], [200, day(28), later]]);
    await make('OLD', day(20), 500, [[500, day(28), later]]);
    await make('RETURN', day(28), 200, [[100, day(28)]], { returnedAmount: 100 }); // the money still came in
    await make('BKASH', day(28), 70, [[70, day(28), { verificationStatus: 'pending' }]]);
    await make('UNDONE', day(28), 90, [[90, day(28, '07:00:00'), { ...later, isReversed: true }]]);
    await make('ONLINE', day(28), 60, [[60, day(27)]]); // paid the day before the invoice was made
    await pay(null, 45, day(28), { method: 'bkash' }); // online order advance, no invoice yet
    await pay(null, 40, day(28), { paymentType: 'refund' });

    const user = { _id: new (await import('mongodb')).ObjectId(), role: 'super_admin' };
    const two = (d) => String(d).padStart(2, '0');
    const get = (from, to, view) => listInvoices({ from: `2026-12-${two(from)}`, to: `2026-12-${two(to)}`, view, limit: '50' }, user);
    const names = async (view) => (await get(28, 28, view)).items.map((i) => i.invoiceNumber).sort();
    assert.deepEqual(await names('paid'), ['CASH', 'SAMEDAY']);
    assert.deepEqual(await names('partial'), ['RETURN', 'SAMEDAY-PART']);
    assert.deepEqual(await names('collected'), ['LATER', 'NEXTDAY', 'OLD']);

    for (const [from, to] of [[27, 27], [28, 28], [27, 28], [1, 31]]) {
      const s = (await get(from, to)).summary;
      const cash = (await C.payments.find({ paymentType: 'collection', verificationStatus: 'verified', isReversed: { $ne: true }, receivedAt: { $gte: day(two(from), '00:00:00'), $lte: day(two(to), '17:59:59') } }).toArray()).reduce((t, p) => t + p.amount, 0);
      assert.equal(s.paidAmount + s.partialAmount + s.collectedAmount + s.advance, cash, `${from}-${to}`);
      assert.equal(s.received, cash);
    }
    const today = (await get(28, 28)).summary;
    assert.deepEqual([today.paidAmount, today.partialAmount, today.collectedAmount, today.advance, today.refunded], [600, 500, 835, 45, 40]);
    assert.deepEqual(today.methods, { cash: 1935, bkash: 45 });
    // a sale part-paid on its day stays "partial" for that day, also after the rest was paid later
    assert.equal((await get(27, 27)).summary.partialAmount, 300);
  } finally {
    await db.getDb().dropDatabase();
    await db.closeDB();
  }
});
