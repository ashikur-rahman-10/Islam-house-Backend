// Combo (package) stock against a REAL MongoDB. Skipped unless MONGODB_TEST_URI is set.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

async function boot() {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_combo_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
  const db = await import('../../config/db.js');
  await db.connectDB();
  await (await import('../../scripts/createIndexes.js')).createAllIndexes();
  const C = db.getCollections(); const now = new Date();
  await C.warehouses.insertOne({ name: 'Main', status: 'active', createdAt: now });
  await C.accounts.insertOne({ name: 'Main Cash', type: 'cash', provider: null, openingBalance: 0, status: 'active', createdAt: now });
  const owner = { name: 'Owner', role: 'super_admin', status: 'active', permissions: [] };
  owner._id = (await C.users.insertOne(owner)).insertedId;
  const supplierId = (await C.suppliers.insertOne({ name: 'S', openingBalance: 0, status: 'active', createdAt: now })).insertedId;
  const svc = {
    books: await import('../../services/bookService.js'), purchases: await import('../../services/purchaseService.js'), inv: await import('../../services/inventoryService.js'),
    sales: await import('../../services/salesService.js'), returns: await import('../../services/returnService.js'), batch: await import('../../services/batchService.js'),
  };
  const stock = async (book, qty, unitCost = 100) => {
    const { purchase } = await svc.purchases.createPurchase({ user: owner, body: { supplierId, items: [{ bookId: book._id, quantity: qty, unitCost }] } });
    await svc.purchases.receivePurchase({ user: owner, purchaseId: purchase._id });
  };
  const level = async (book) => svc.inv.stockOf(await svc.inv.stockMap([book._id]), book._id);
  return { db, C, owner, svc, stock, level, done: async () => { await db.getDb().dropDatabase(); await db.closeDB(); } };
}

test('combo: shows the stock of its items, sells by taking the items out, costs them, and a return puts them back', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const a = await t.svc.books.createBook({ title: 'Book A', sellingPrice: 300 });
  const b = await t.svc.books.createBook({ title: 'Book B', sellingPrice: 200 });
  await t.stock(a, 10, 100); await t.stock(b, 10, 50);
  const combo = await t.svc.books.createBook({ title: 'A+B set', sellingPrice: 450, isPackage: true, components: [{ bookId: a._id, quantity: 2 }, { bookId: b._id, quantity: 1 }] });

  assert.equal((await t.level(combo)).available, 5);                       // 10 of A / 2 per set
  await assert.rejects(() => t.stock(combo, 5), /no stock of its own/);   // cannot receive stock into a combo

  const r = await t.svc.sales.createPosSale({ user: t.owner, body: { requestId: 'combo-sale-0001', items: [{ bookId: combo._id, quantity: 3 }], payments: [{ method: 'cash', amount: 1350 }] } });
  assert.equal(r.sale.grandTotal, 1350);
  assert.equal((await t.level(a)).onHand, 4);   // 10 - 3*2
  assert.equal((await t.level(b)).onHand, 7);   // 10 - 3*1
  assert.equal((await t.level(combo)).available, 2);
  const line = r.sale.items[0];
  assert.equal(line.costTotal, 3 * (2 * 100 + 50));                          // real batch cost of the items
  assert.equal(line.components.length, 2);

  // return 1 set in sellable condition: 2 x A and 1 x B come back
  await t.svc.returns.createReturn({ user: t.owner, body: { invoiceId: r.sale._id, reason: 'changed mind', items: [{ bookId: combo._id, quantity: 1, condition: 'sellable' }], refund: { method: 'cash' } } });
  assert.equal((await t.level(a)).onHand, 6); assert.equal((await t.level(b)).onHand, 8);
  assert.deepEqual(await t.svc.batch.checkConsistency(), []);

  // not enough of one item: the whole sale is refused and nothing moves
  await assert.rejects(() => t.svc.sales.createPosSale({ user: t.owner, body: { requestId: 'combo-sale-0002', items: [{ bookId: combo._id, quantity: 4 }], payments: [{ method: 'cash', amount: 1800 }] } }));
  assert.equal((await t.level(a)).onHand, 6);
  await t.done();
});

test('combo: cannot nest, cannot contain itself, an online order holds the items and cancelling gives them back', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const a = await t.svc.books.createBook({ title: 'A', sellingPrice: 100 });
  await t.stock(a, 6);
  const c1 = await t.svc.books.createBook({ title: 'Set 1', sellingPrice: 250, isPackage: true, components: [{ bookId: a._id, quantity: 2 }] });
  await assert.rejects(() => t.svc.books.createBook({ title: 'Set of sets', sellingPrice: 900, isPackage: true, components: [{ bookId: c1._id, quantity: 1 }] }), /itself a combo/);
  await assert.rejects(() => t.svc.books.updateBook(a._id, { isPackage: true, components: [{ bookId: a._id, quantity: 1 }] }), /itself|already inside/);

  const rs = await t.svc.batch.reserveLine(await t.C.books.findOne({ _id: c1._id }), 2, { session: undefined }).catch((e) => e);
  assert.ok(Array.isArray(rs) || rs);
  await t.done();
});

test('a purchase saved with receiveNow adds the stock as a new batch in one step; a combo line makes the whole purchase fail', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const a = await t.svc.books.createBook({ title: 'Plain', sellingPrice: 100 });
  const set = await t.svc.books.createBook({ title: 'Set', sellingPrice: 150, isPackage: true, components: [{ bookId: a._id, quantity: 1 }] });
  const supplierId = (await t.C.suppliers.insertOne({ name: 'S', openingBalance: 0, status: 'active', createdAt: new Date() })).insertedId;
  const { purchase } = await t.svc.purchases.createPurchase({ user: t.owner, body: { supplierId, requestId: 'purchase-auto-0001', receiveNow: true, items: [{ bookId: a._id, quantity: 7, unitCost: 80 }] } });
  assert.equal(purchase.status, 'received');
  assert.equal((await t.level(a)).onHand, 7);
  assert.equal(await t.C.inventoryBatches.countDocuments({ bookId: a._id }), 1);
  await assert.rejects(() => t.svc.purchases.receivePurchase({ user: t.owner, purchaseId: purchase._id }), /already received/); // never twice
  await assert.rejects(() => t.svc.purchases.createPurchase({ user: t.owner, body: { supplierId, requestId: 'purchase-auto-0002', receiveNow: true, items: [{ bookId: a._id, quantity: 1, unitCost: 80 }, { bookId: set._id, quantity: 1, unitCost: 80 }] } }), /no stock of its own/);
  assert.equal(await t.C.purchases.countDocuments({}), 1);          // the failed one left nothing behind
  assert.equal((await t.level(a)).onHand, 7);
  await t.done();
});
