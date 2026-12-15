// End-to-end business workflow against a REAL MongoDB replica set (transactions required).
// Skipped unless MONGODB_TEST_URI is set. Uses a throw-away database that is dropped at the end.
//   MONGODB_TEST_URI="mongodb+srv://.../?retryWrites=true" npm test
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('purchase -> POS/online sales -> due -> return -> reports reconcile', { skip, timeout: 120000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_test_${Date.now()}`;
  const db = await import('../../config/db.js');
  const { createAllIndexes } = await import('../../scripts/createIndexes.js');
  await db.connectDB();
  await createAllIndexes();
  const C = db.getCollections();
  const now = new Date();

  // ---- fixtures ----
  await C.warehouses.insertOne({ name: 'Main', status: 'active', createdAt: now });
  await C.accounts.insertMany([
    { name: 'Main Cash', type: 'cash', provider: null, openingBalance: 0, status: 'active', createdAt: now },
    { name: 'Main Bank', type: 'bank', provider: null, openingBalance: 0, status: 'active', createdAt: now },
  ]);
  const admin = { _id: (await C.users.insertOne({ role: 'super_admin', name: 'A', email: 'a@x.com', status: 'active', permissions: [] })).insertedId, role: 'super_admin', permissions: [] };
  const exec = { _id: (await C.users.insertOne({ role: 'sales_executive', name: 'S', email: 's@x.com', status: 'active', permissions: [] })).insertedId, role: 'sales_executive', permissions: [] };
  const custUser = { _id: (await C.users.insertOne({ role: 'customer', name: 'C', email: 'c@x.com', status: 'active', permissions: [] })).insertedId, role: 'customer', permissions: [] };
  await C.customers.insertOne({ userId: custUser._id, name: 'Cust', phone: '01700000000', email: 'c@x.com', addresses: [], status: 'active', createdAt: now });

  const { createBook } = await import('../../services/bookService.js');
  const { createPurchase, receivePurchase, supplierBalances } = await import('../../services/purchaseService.js');
  const { createPosSale } = await import('../../services/salesService.js');
  const { stockMap, stockOf } = await import('../../services/inventoryService.js');
  const { adjustStock, checkConsistency } = await import('../../services/batchService.js');
  const { createCustomer } = await import('../../services/customerService.js');
  const { createReturn } = await import('../../services/returnService.js');
  const { reversePayment } = await import('../../services/paymentService.js');
  const orders = await import('../../services/orderService.js');
  const reports = await import('../../services/reportService.js');
  const { recordPayment } = await import('../../services/paymentService.js');
  const stock = async (id) => stockOf(await stockMap([id]), id);

  const book = await createBook({ title: 'Test Book', sellingPrice: 300, purchaseCost: 0 });
  const supplierId = (await C.suppliers.insertOne({ name: 'Sup', openingBalance: 0, status: 'active', createdAt: now })).insertedId;

  // ---- purchase: ordering does not change stock, receiving does (once) ----
  const { purchase } = await createPurchase({ user: admin, body: { supplierId, additionalCost: 450, items: [{ bookId: book._id, quantity: 50, unitCost: 180 }], payment: { amount: 5000, method: 'cash' } } });
  assert.equal((await stock(book._id)).onHand, 0);
  await receivePurchase({ user: admin, purchaseId: purchase._id });
  await assert.rejects(() => receivePurchase({ user: admin, purchaseId: purchase._id }), /already received/);
  assert.equal((await stock(book._id)).onHand, 50);
  assert.equal((await C.books.findOne({ _id: book._id })).purchaseCost, 189); // 180 + 450/50
  assert.equal((await supplierBalances())[0].outstanding, 4450); // 9450 - 5000

  // ---- POS sale with partial payment, duplicate request, over-sale ----
  const walker = await createCustomer({ name: 'Regular', phone: '01711111111' });
  const sale1 = await createPosSale({ user: exec, body: { requestId: 'req-00000001', items: [{ bookId: book._id, quantity: 2 }], customerId: walker._id, payments: [{ method: 'cash', amount: 200 }] } });
  assert.equal(sale1.sale.grandTotal, 600);
  assert.equal(sale1.sale.dueAmount, 400);
  assert.equal(sale1.sale.items[0].unitCostSnapshot, 189);
  const dup = await createPosSale({ user: exec, body: { requestId: 'req-00000001', items: [{ bookId: book._id, quantity: 2 }], customerId: walker._id, payments: [{ method: 'cash', amount: 200 }] } });
  assert.equal(dup.duplicate, true);
  assert.equal(String(dup.sale._id), String(sale1.sale._id));
  assert.equal((await stock(book._id)).onHand, 48); // not deducted twice
  assert.equal(await C.sales.countDocuments({}), 1);
  await assert.rejects(() => createPosSale({ user: exec, body: { requestId: 'req-00000002', items: [{ bookId: book._id, quantity: 1 }] } }).then(() => { throw new Error('should be due-sale error'); }), /customer/i);

  // ---- concurrency: 12 parallel single-copy sales against 5 copies ----
  await adjustStock({ bookId: book._id, type: 'adjustment', newQuantity: 5, reason: 'test setup', user: admin });
  const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) =>
    createPosSale({ user: exec, body: { requestId: `race-${String(i).padStart(8, '0')}`, items: [{ bookId: book._id, quantity: 1 }], payments: [{ method: 'cash', amount: 300 }] } })));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
  assert.equal((await stock(book._id)).onHand, 0); // never negative

  // ---- online order: reserve, cancel releases, ship deducts, COD collected ----
  await adjustStock({ bookId: book._id, type: 'adjustment', newQuantity: 10, unitCost: 189, reason: 'restock for online test', user: admin });
  const addr = { name: 'Cust', phone: '01700000000', address: 'House 1, Road 2', area: 'Dhaka' };
  const o1 = (await orders.createOrder({ user: custUser, body: { requestId: 'ord-00000001', items: [{ bookId: book._id, quantity: 3 }], paymentMethod: 'cod', deliveryAddress: addr } })).order;
  assert.equal(o1.shippingFee, 70);
  assert.equal((await stock(book._id)).available, 7);
  await orders.cancelOrder({ user: custUser, orderId: o1._id, asCustomer: true });
  assert.equal((await stock(book._id)).available, 10);

  const o2 = (await orders.createOrder({ user: custUser, body: { requestId: 'ord-00000002', items: [{ bookId: book._id, quantity: 2 }], paymentMethod: 'cod', deliveryAddress: addr } })).order;
  for (const s of ['confirmed', 'processing', 'shipped']) await orders.updateStatus({ user: admin, orderId: o2._id, status: s });
  let st = await stock(book._id);
  assert.deepEqual([st.onHand, st.reserved], [8, 0]);
  const shipped = await C.orders.findOne({ _id: o2._id });
  const inv = await C.sales.findOne({ _id: shipped.invoiceId });
  assert.equal(inv.grandTotal, 670); // 600 + 70 shipping
  assert.equal(await C.sales.countDocuments({ orderId: o2._id }), 1);
  await orders.updateStatus({ user: admin, orderId: o2._id, status: 'delivered', collect: { method: 'cash' } });
  assert.equal((await C.sales.findOne({ _id: inv._id })).dueAmount, 0);

  // ---- settlement: partial, then over-payment rejected ----
  const s1 = await C.sales.findOne({ _id: sale1.sale._id });
  await db.runInTransaction((session) => recordPayment({ invoice: s1, method: 'cash', amount: 100, user: admin, canVerify: true, session }));
  assert.equal((await C.sales.findOne({ _id: s1._id })).dueAmount, 300);
  await assert.rejects(() => db.runInTransaction((session) => recordPayment({ invoice: { ...s1, dueAmount: 300 }, method: 'cash', amount: 1000, user: admin, canVerify: true, session })));

  // ---- return 1 of 2 books (restock): due 300 -> 0, no cash refund, stock +1 ----
  const before = (await stock(book._id)).onHand;
  const ret = await createReturn({ user: admin, body: { requestId: 'ret-00000001', invoiceId: s1._id, reason: 'customer return', items: [{ bookId: book._id, quantity: 1, condition: 'sellable' }] } });
  assert.equal(ret.return.totalRefund, 300);
  assert.equal(ret.return.cashRefund, 0);
  assert.equal((await stock(book._id)).onHand, before + 1);
  assert.equal((await C.sales.findOne({ _id: s1._id })).dueAmount, 0);
  await assert.rejects(() => createReturn({ user: admin, body: { requestId: 'ret-00000002', invoiceId: s1._id, reason: 'again', items: [{ bookId: book._id, quantity: 2, condition: 'sellable' }] } }), /exceeds/);

  // ---- payment reversal keeps history and re-opens the due ----
  const cashPay = await C.payments.findOne({ invoiceId: s1._id, amount: 100 });
  await db.runInTransaction((session) => reversePayment({ paymentId: cashPay._id, reason: 'entered wrong', user: admin, session }));
  assert.equal(await C.payments.countDocuments({ paymentType: 'reversal' }), 1);

  // ---- reconciliation ----
  // 1. stock: sum of movements == on hand
  const [mv] = await C.stockMovements.aggregate([{ $match: { bookId: book._id } }, { $group: { _id: null, q: { $sum: '$quantityChange' } } }]).toArray();
  assert.equal(mv.q, (await stock(book._id)).onHand);
  // 2. money: per-account ledger == collections - reversals - refunds - expenses - supplier payments
  const ft = await C.financialTransactions.aggregate([{ $group: { _id: null, net: { $sum: { $cond: [{ $eq: ['$direction', 'in'] }, '$amount', { $multiply: ['$amount', -1] }] } } } }]).toArray();
  const pay = await C.payments.aggregate([{ $match: { verificationStatus: 'verified' } }, { $group: { _id: '$paymentType', t: { $sum: '$amount' } } }]).toArray();
  const p = Object.fromEntries(pay.map((x) => [x._id, x.t]));
  const sp = (await C.supplierPayments.aggregate([{ $group: { _id: null, t: { $sum: '$amount' } } }]).toArray())[0]?.t || 0;
  assert.equal(Math.round(ft[0].net * 100), Math.round(((p.collection || 0) - (p.reversal || 0) - (p.refund || 0) - sp) * 100));
  // 3. invoice paid == verified collections - reversals - refunds
  for (const s of await C.sales.find({}).toArray()) {
    const rows = await C.payments.find({ invoiceId: s._id, verificationStatus: 'verified' }).toArray();
    const net = rows.reduce((a, r) => a + (r.paymentType === 'collection' ? r.amount : -r.amount), 0);
    assert.equal(Math.round((s.paidAmount - s.refundedAmount) * 100), Math.round(net * 100), s.invoiceNumber);
  }
  // 4. profit & loss from real transactions
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
  const pl = (await reports.profitLoss({ from: today, to: today })).summary;
  const allSales = await C.sales.find({}).toArray();
  const gross = allSales.reduce((a, s) => a + s.subtotal, 0);
  const cogsSold = allSales.reduce((a, s) => a + s.items.reduce((x, i) => x + i.costTotal, 0), 0);
  assert.equal(pl.grossSales, gross);
  assert.equal(pl.salesReturns, 300);
  assert.equal(pl.netSales, gross - 300);
  assert.equal(pl.cogs, cogsSold - 189); // restocked return gives its cost back
  assert.equal(pl.grossProfit, pl.netSales - pl.cogs);

  // aggregate stock equals the sum of its batches
  assert.deepEqual(await checkConsistency(), []);

  await db.getDb().dropDatabase();
  await db.closeDB();
});
