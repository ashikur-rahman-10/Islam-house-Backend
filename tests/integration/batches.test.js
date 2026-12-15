// Batch/FIFO + customer behaviour against a REAL MongoDB replica set. Skipped unless MONGODB_TEST_URI is set.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

async function boot() {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_batch_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
  const db = await import('../../config/db.js');
  await db.connectDB();
  await (await import('../../scripts/createIndexes.js')).createAllIndexes();
  const C = db.getCollections(); const now = new Date();
  await C.warehouses.insertOne({ name: 'Main', status: 'active', createdAt: now });
  await C.accounts.insertOne({ name: 'Main Cash', type: 'cash', provider: null, openingBalance: 0, status: 'active', createdAt: now });
  const mk = async (role) => ({ _id: (await C.users.insertOne({ role, name: role, email: `${role}@x.com`, status: 'active', permissions: [] })).insertedId, role, permissions: [] });
  const admin = await mk('super_admin'); const exec = await mk('sales_executive'); const cust = await mk('customer');
  await C.customers.insertOne({ userId: cust._id, name: 'Web', phone: '01700000000', phoneNormalized: '01700000000', addresses: [], status: 'active', createdAt: now });
  const supplierId = (await C.suppliers.insertOne({ name: 'S', openingBalance: 0, status: 'active', createdAt: now })).insertedId;
  const svc = {
    books: await import('../../services/bookService.js'), purchases: await import('../../services/purchaseService.js'),
    sales: await import('../../services/salesService.js'), batch: await import('../../services/batchService.js'),
    orders: await import('../../services/orderService.js'), returns: await import('../../services/returnService.js'),
    customers: await import('../../services/customerService.js'), inv: await import('../../services/inventoryService.js'),
  };
  const receive = async (book, quantity, unitCost) => {
    const { purchase } = await svc.purchases.createPurchase({ user: admin, body: { supplierId, items: [{ bookId: book._id, quantity, unitCost }] } });
    await svc.purchases.receivePurchase({ user: admin, purchaseId: purchase._id });
    return purchase;
  };
  const sell = (bookId, quantity, extra = {}, rid = `r${Math.random().toString(16).slice(2, 12)}`) => svc.sales.createPosSale({
    user: exec, body: { requestId: rid, items: [{ bookId, quantity }], payments: [{ method: 'cash', amount: 300 * quantity }], ...extra } });
  return { db, C, admin, exec, cust, svc, receive, sell, done: async () => { await db.getDb().dropDatabase(); await db.closeDB(); } };
}

test('Batch A and B keep their own costs; FIFO sale spans both and COGS uses real batch cost', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'FIFO Book', sellingPrice: 300 });
  const p1 = await t.receive(book, 100, 200);
  const p2 = await t.receive(book, 50, 230);
  const batches = await t.C.inventoryBatches.find({ bookId: book._id }).sort({ receivedAt: 1, _id: 1 }).toArray();
  assert.deepEqual(batches.map((b) => [b.landedUnitCost, b.quantityRemaining]), [[200, 100], [230, 50]]); // B did not overwrite A

  // receiving the same purchase again must not add stock or batches
  await assert.rejects(() => t.svc.purchases.receivePurchase({ user: t.admin, purchaseId: p1._id }), /already received/);
  assert.equal(await t.C.inventoryBatches.countDocuments({ purchaseId: p1._id }), 1);
  assert.equal(p2.items[0].quantity, 50);

  const { sale } = await t.sell(book._id, 120);
  assert.equal(sale.items[0].costTotal, 24600);                       // 100x200 + 20x230
  assert.deepEqual(sale.items[0].batchAllocations.map((a) => a.quantity), [100, 20]);
  const after = await t.C.inventoryBatches.find({ bookId: book._id }).sort({ receivedAt: 1, _id: 1 }).toArray();
  assert.deepEqual(after.map((b) => [b.quantityRemaining, b.status]), [[0, 'depleted'], [30, 'active']]);
  const st = await t.svc.inv.stockMap([book._id]);
  assert.equal(t.svc.inv.stockOf(st, book._id).onHand, 30);
  assert.deepEqual(await t.svc.batch.checkConsistency(), []);
  await t.done();
});

test('concurrent sales cannot oversell a batch or the aggregate; repeated checkout creates one invoice', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Race Book', sellingPrice: 300 });
  await t.receive(book, 5, 100);
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => t.sell(book._id, 1)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
  const b = await t.C.inventoryBatches.findOne({ bookId: book._id });
  assert.equal(b.quantityRemaining, 0);
  assert.equal(t.svc.inv.stockOf(await t.svc.inv.stockMap([book._id]), book._id).onHand, 0);

  await t.receive(book, 3, 100);
  const same = await Promise.all(Array.from({ length: 4 }, () => t.sell(book._id, 1, {}, 'same-request-id-1')));
  assert.equal(new Set(same.map((r) => String(r.sale._id))).size, 1);   // one invoice
  assert.equal(t.svc.inv.stockOf(await t.svc.inv.stockMap([book._id]), book._id).onHand, 2); // deducted once
  assert.deepEqual(await t.svc.batch.checkConsistency(), []);
  await t.done();
});

test('online order: reserve -> cancel releases the same batches; ship consumes them once', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Online Book', sellingPrice: 300 });
  await t.receive(book, 10, 100); await t.receive(book, 10, 150);
  const addr = { name: 'Web', phone: '01700000000', address: 'House 1, Road 2', area: 'Dhaka' };
  const place = (n, rid) => t.svc.orders.createOrder({ user: t.cust, body: { requestId: rid, items: [{ bookId: book._id, quantity: n }], paymentMethod: 'cod', deliveryAddress: addr } });
  const o1 = (await place(15, 'order-req-0001')).order;                // 10 from batch 1 + 5 from batch 2
  let bs = await t.C.inventoryBatches.find({ bookId: book._id }).sort({ receivedAt: 1, _id: 1 }).toArray();
  assert.deepEqual(bs.map((b) => b.quantityReserved), [10, 5]);
  await assert.rejects(() => place(10, 'order-req-0002'), /stock/i);   // only 5 free: the same copies cannot be reserved twice
  await t.svc.orders.cancelOrder({ user: t.cust, orderId: o1._id, asCustomer: true });
  bs = await t.C.inventoryBatches.find({ bookId: book._id }).sort({ receivedAt: 1, _id: 1 }).toArray();
  assert.deepEqual(bs.map((b) => [b.quantityReserved, b.quantityRemaining]), [[0, 10], [0, 10]]);

  const o2 = (await place(12, 'order-req-0003')).order;
  for (const s of ['confirmed', 'processing', 'shipped']) await t.svc.orders.updateStatus({ user: t.admin, orderId: o2._id, status: s });
  bs = await t.C.inventoryBatches.find({ bookId: book._id }).sort({ receivedAt: 1, _id: 1 }).toArray();
  assert.deepEqual(bs.map((b) => [b.quantityReserved, b.quantityRemaining]), [[0, 0], [0, 8]]); // deducted exactly once
  const inv = await t.C.sales.findOne({ orderId: o2._id });
  assert.equal(inv.items[0].costTotal, 10 * 100 + 2 * 150);
  assert.deepEqual(await t.svc.batch.checkConsistency(), []);
  await t.done();
});

test('returns: sellable goes back to its original batch, damaged is held separately', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Return Book', sellingPrice: 300 });
  await t.receive(book, 10, 100);
  const { sale } = await t.sell(book._id, 4);
  await t.svc.returns.createReturn({ user: t.admin, body: { requestId: 'return-req-001', invoiceId: sale._id, reason: 'wrong book', items: [{ bookId: book._id, quantity: 1, condition: 'sellable' }], refund: { method: 'cash' } } });
  const r2 = await t.svc.returns.createReturn({ user: t.admin, body: { requestId: 'return-req-002', invoiceId: sale._id, reason: 'torn pages', items: [{ bookId: book._id, quantity: 1, condition: 'damaged' }], refund: { method: 'cash' } } });
  const b = await t.C.inventoryBatches.findOne({ bookId: book._id });
  assert.equal(b.quantityRemaining, 7);                                 // 10 - 4 + 1 sellable (damaged NOT restocked)
  const d = await t.C.damagedStock.find({}).toArray();
  assert.deepEqual(d.map((x) => [x.quantity, x.unitCost]), [[1, 100]]);
  assert.equal(r2.return.items[0].costRestored, 0);
  assert.equal(t.svc.inv.stockOf(await t.svc.inv.stockMap([book._id]), book._id).onHand, 7);
  assert.deepEqual(await t.svc.batch.checkConsistency(), []);
  await t.done();
});

test('customers: walk-in needs no record; same mobile number allowed; explicit selection; audited later assignment', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Cust Book', sellingPrice: 300 });
  await t.receive(book, 20, 100);
  const before = await t.C.customers.countDocuments({});
  const walk = await t.sell(book._id, 1);
  assert.equal(walk.sale.customerId, null);
  assert.equal(walk.sale.customerType, 'walk_in');
  assert.equal(walk.sale.salesExecutiveId.toString(), t.exec._id.toString());
  assert.equal(await t.C.customers.countDocuments({}), before);        // no customer created

  const a = await t.svc.customers.createCustomer({ name: 'Rahim', phone: '01712-345678', address: 'Mirpur, Dhaka' });
  const b = await t.svc.customers.createCustomer({ name: 'Karim', phone: '+8801712345678', address: 'Uttara, Dhaka' });
  assert.notEqual(String(a._id), String(b._id));                       // no merge, no unique-index error
  const found = await t.svc.customers.searchCustomers({ q: '0171234' });
  assert.deepEqual(found.items.map((c) => c.name).sort(), ['Karim', 'Rahim']);
  assert.equal(found.items.find((c) => c.name === 'Rahim').phone, '01712-345678'); // display format preserved
  assert.equal((await t.svc.customers.searchCustomers({ q: '01712', limit: 1 })).items.length, 1); // paginated

  const picked = await t.sell(book._id, 1, { customerId: b._id });
  assert.equal(String(picked.sale.customerId), String(b._id));
  assert.equal(picked.sale.customerSnapshot.address, 'Uttara, Dhaka');
  await t.C.customers.updateOne({ _id: b._id }, { $set: { addresses: [{ address: 'Changed', area: '', isDefault: true }] } });
  assert.equal((await t.C.sales.findOne({ _id: picked.sale._id })).customerSnapshot.address, 'Uttara, Dhaka'); // history unchanged

  await t.svc.customers.assignCustomerToInvoice({ invoiceId: walk.sale._id, customerId: a._id, reason: 'customer asked for a named bill', user: t.admin });
  assert.equal(await t.C.auditLogs.countDocuments({ action: 'invoice.customer_assigned' }), 1);
  await assert.rejects(() => t.svc.customers.assignCustomerToInvoice({ invoiceId: walk.sale._id, customerId: b._id, reason: 'again', user: t.admin }), /already has a customer/);
  await assert.rejects(() => t.sell(book._id, 1, { payments: [{ method: 'cash', amount: 100 }] }), /registered customer/); // due sale needs a customer
  await t.done();
});
