// Quotations, reservation, discounts, feature flags and shared phones against a REAL MongoDB replica set.
// Skipped unless MONGODB_TEST_URI is set (same convention as the other integration tests).
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

async function boot() {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_quote_${Date.now()}_${Math.floor(Math.random() * 1e4)}`;
  const db = await import('../../config/db.js');
  await db.connectDB();
  await (await import('../../scripts/createIndexes.js')).createAllIndexes();
  const C = db.getCollections(); const now = new Date();
  await C.warehouses.insertOne({ name: 'Main', status: 'active', createdAt: now });
  await C.accounts.insertOne({ name: 'Main Cash', type: 'cash', provider: null, openingBalance: 0, status: 'active', createdAt: now });
  const mk = async (role, n) => {
    const doc = { role, name: `${role}-${n}`, email: `${role}${n}@x.com`, status: 'active', permissions: [] };
    return { ...doc, _id: (await C.users.insertOne(doc)).insertedId };
  };
  const owner = await mk('super_admin', 1); const admin = await mk('admin', 2); const exec = await mk('sales_executive', 3);
  const supplierId = (await C.suppliers.insertOne({ name: 'S', openingBalance: 0, status: 'active', createdAt: now })).insertedId;
  const svc = {
    books: await import('../../services/bookService.js'), purchases: await import('../../services/purchaseService.js'),
    q: await import('../../services/quotationService.js'), res: await import('../../services/quotationReservation.js'),
    sales: await import('../../services/salesService.js'), inv: await import('../../services/inventoryService.js'),
    features: await import('../../services/featureService.js'), customers: await import('../../services/customerService.js'),
  };
  const stock = async (book, qty) => {
    const { purchase } = await svc.purchases.createPurchase({ user: owner, body: { supplierId, items: [{ bookId: book._id, quantity: qty, unitCost: 100 }] } });
    await svc.purchases.receivePurchase({ user: owner, purchaseId: purchase._id });
  };
  const quote = (user, bookId, quantity, extra = {}) => svc.q.createQuotation({
    user, body: { requestId: `rq-${Math.random().toString(16).slice(2, 12)}`, customerName: 'Walk Prospect', items: [{ bookId, quantity }], validUntil: new Date(Date.now() + 7 * 86400000), ...extra },
  }).then((r) => r.quotation);
  const onHand = async (book) => svc.inv.stockOf(await svc.inv.stockMap([book._id]), book._id);
  const toAccepted = async (q) => {
    await svc.q.transition({ user: exec, id: q._id, action: 'submit' });
    await svc.q.transition({ user: admin, id: q._id, action: 'approve' });
    return svc.q.transition({ user: exec, id: q._id, action: 'accept' });
  };
  return { db, C, owner, admin, exec, svc, stock, quote, onHand, toAccepted, done: async () => { await db.getDb().dropDatabase(); await db.closeDB(); } };
}

test('creating a quotation never touches stock; prices are a snapshot', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Snap', sellingPrice: 300 });
  await t.stock(book, 10);
  const q = await t.quote(t.exec, book._id, 2);
  assert.equal(q.lines[0].unitPrice, 300);
  assert.equal((await t.onHand(book)).onHand, 10);
  assert.equal((await t.onHand(book)).reserved, 0);
  await t.svc.books.updateBook(book._id, { sellingPrice: 500 }); // later price change
  assert.equal((await t.svc.q.getQuotation({ user: t.exec, id: q._id })).lines[0].unitPrice, 300);
  await t.done();
});

test('same request id does not create a second quotation', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Idem', sellingPrice: 100 });
  const body = { requestId: 'same-request-1', customerName: 'A', items: [{ bookId: book._id, quantity: 1 }], validUntil: new Date(Date.now() + 86400000) };
  const a = await t.svc.q.createQuotation({ user: t.exec, body }); const b = await t.svc.q.createQuotation({ user: t.exec, body });
  assert.equal(b.duplicate, true); assert.equal(String(a.quotation._id), String(b.quotation._id));
  assert.equal(await t.C.quotations.countDocuments({}), 1);
  await t.done();
});

test('conversion: one invoice only, stock deducted once, no self-approval', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Conv', sellingPrice: 300 });
  await t.stock(book, 10);
  const q = await t.quote(t.exec, book._id, 3);
  await t.svc.q.transition({ user: t.exec, id: q._id, action: 'submit' });
  await assert.rejects(() => t.svc.q.transition({ user: t.exec, id: q._id, action: 'approve' }), /cannot approve/); // creator is not an approver
  await t.svc.q.transition({ user: t.admin, id: q._id, action: 'approve' });
  await t.svc.q.transition({ user: t.exec, id: q._id, action: 'accept' });
  const body = { payments: [{ method: 'cash', amount: 900 }] };
  const first = await t.svc.q.convertQuotation({ user: t.exec, id: q._id, body });
  const second = await t.svc.q.convertQuotation({ user: t.exec, id: q._id, body }).catch((e) => e);
  assert.ok(first.sale.invoiceNumber);
  assert.ok(second.duplicate === true || /already converted/.test(second.message));
  assert.equal(await t.C.sales.countDocuments({ quotationId: q._id }), 1);
  assert.equal((await t.onHand(book)).onHand, 7); // 10 - 3, not 10 - 6
  await t.done();
});

test('expired quotation cannot be converted', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Exp', sellingPrice: 100 });
  await t.stock(book, 5);
  const q = await t.toAccepted(await t.quote(t.exec, book._id, 1));
  await t.C.quotations.updateOne({ _id: q._id }, { $set: { validUntil: new Date(Date.now() - 1000) } });
  await assert.rejects(() => t.svc.q.convertQuotation({ user: t.exec, id: q._id, body: { payments: [{ method: 'cash', amount: 100 }] } }), /expired/);
  assert.equal(await t.C.sales.countDocuments({}), 0);
  await t.done();
});

test('reservation: holds stock, releases on reject, is consumed (not doubled) on conversion', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Hold', sellingPrice: 100 });
  await t.stock(book, 10);

  const a = await t.toAccepted(await t.quote(t.exec, book._id, 4));
  await t.svc.res.reserveForQuotation({ user: t.admin, id: a._id });
  let s = await t.onHand(book); assert.deepEqual([s.onHand, s.reserved, s.available], [10, 4, 6]);
  await assert.rejects(() => t.svc.res.reserveForQuotation({ user: t.admin, id: a._id }), /already reserved/);
  await t.svc.q.transition({ user: t.exec, id: a._id, action: 'reject', reason: 'customer declined' });
  s = await t.onHand(book); assert.deepEqual([s.onHand, s.reserved], [10, 0]);

  const b = await t.toAccepted(await t.quote(t.exec, book._id, 4));
  await t.svc.res.reserveForQuotation({ user: t.admin, id: b._id });
  await t.svc.q.convertQuotation({ user: t.exec, id: b._id, body: { payments: [{ method: 'cash', amount: 400 }] } });
  s = await t.onHand(book); assert.deepEqual([s.onHand, s.reserved], [6, 0]);
  assert.deepEqual(await (await import('../../services/batchService.js')).checkConsistency(), []);
  await t.done();
});

test('reservation refuses when stock is short and expired reservations are swept', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Short', sellingPrice: 100 });
  await t.stock(book, 3);
  const big = await t.toAccepted(await t.quote(t.exec, book._id, 5));
  await assert.rejects(() => t.svc.res.reserveForQuotation({ user: t.admin, id: big._id }));
  assert.equal((await t.onHand(book)).reserved, 0);
  const ok = await t.toAccepted(await t.quote(t.exec, book._id, 2));
  await t.svc.res.reserveForQuotation({ user: t.admin, id: ok._id });
  await t.C.quotations.updateOne({ _id: ok._id }, { $set: { validUntil: new Date(Date.now() - 1000) } });
  assert.equal(await t.svc.res.releaseExpiredReservations(), 1);
  assert.equal((await t.onHand(book)).reserved, 0);
  await t.done();
});

test('turning the reservation feature off releases held stock after confirmation', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Flag', sellingPrice: 100 });
  await t.stock(book, 5);
  await t.svc.features.changeFlags({ changes: { quotations: true, quotationReservation: true }, actor: t.owner });
  const q = await t.toAccepted(await t.quote(t.exec, book._id, 2));
  await t.svc.res.reserveForQuotation({ user: t.admin, id: q._id });
  await assert.rejects(() => t.svc.features.changeFlags({ changes: { quotationReservation: false }, actor: t.owner }), /Confirmation required/);
  await t.svc.features.changeFlags({ changes: { quotationReservation: false }, confirm: true, actor: t.owner });
  assert.equal((await t.onHand(book)).reserved, 0);
  assert.equal(await t.svc.features.featureEnabled('quotationReservation'), false);
  assert.equal(await t.svc.features.featureEnabled('quotations'), true); // history/other feature untouched
  await t.done();
});

test('discount above the limit needs approval permission; wholesale needs its feature', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  const book = await t.svc.books.createBook({ title: 'Disc', sellingPrice: 200, wholesalePrice: 150 });
  await t.stock(book, 10);
  const over = { items: [{ bookId: book._id, quantity: 1, discountPercent: 30 }], payments: [{ method: 'cash', amount: 200 }] };
  await assert.rejects(() => t.svc.sales.createPosSale({ user: t.exec, body: { requestId: 'disc-a-0001', ...over } }), /limit/);
  const ok = await t.svc.sales.createPosSale({ user: t.admin, body: { requestId: 'disc-b-0002', items: over.items, payments: [{ method: 'cash', amount: 140 }] } });
  assert.equal(ok.sale.grandTotal, 140);
  assert.equal((await t.C.books.findOne({ _id: book._id })).sellingPrice, 200); // master price untouched
  assert.ok(await t.C.auditLogs.findOne({ action: 'sale.discount_approved' }));
  await assert.rejects(() => t.svc.sales.createPosSale({ user: t.admin, body: { requestId: 'whl-c-0003', priceList: 'wholesale', items: [{ bookId: book._id, quantity: 1 }], payments: [{ method: 'cash', amount: 150 }] } }), /turned off/);
  await t.done();
});

test('several customers can share one mobile number', { skip, timeout: 120000 }, async () => {
  const t = await boot();
  await t.svc.customers.createCustomer({ name: 'Rahim', phone: '01711111111' });
  await t.svc.customers.createCustomer({ name: 'Karim', phone: '01711111111' });
  const found = await t.svc.customers.searchCustomers({ q: '01711111111' });
  assert.equal(found.items.length, 2);
  await t.done();
});
