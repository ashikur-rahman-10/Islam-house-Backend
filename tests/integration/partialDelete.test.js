import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('only the chosen parts are deleted', { skip, timeout: 120000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_partial_${Date.now()}`;
  const db = await import('../../config/db.js');
  const { createAllIndexes } = await import('../../scripts/createIndexes.js');
  await db.connectDB();
  await createAllIndexes();
  const C = db.getCollections();
  const { deleteParts, withNeeds } = await import('../../services/partialDeleteService.js');
  const { hashPassword } = await import('../../utils/password.js');
  try {
    assert.deepEqual(withNeeds(['names']).map((p) => p.id), ['stock', 'books', 'names']);
    const { insertedId } = await C.users.insertOne({ role: 'super_admin', status: 'active', username: 'boss', passwordHash: await hashPassword('Zx9!qLmN4vRt') });
    await C.users.insertOne({ role: 'customer', status: 'active' });
    await C.books.insertOne({ title: 'a', sku: 'a', slug: 'a' });
    await C.sales.insertOne({ invoiceNumber: 'i1' });
    await C.expenses.insertOne({ expenseNumber: 'e1' });
    await C.financialTransactions.insertMany([{ referenceType: 'payment' }, { referenceType: 'expense' }]);
    await C.inventory.insertOne({ bookId: 1, warehouseId: 1, quantityOnHand: 5, quantityReserved: 2 });
    const who = { user: { _id: insertedId }, authType: 'employee', password: 'Zx9!qLmN4vRt', confirm: 'DELETE' };

    await assert.rejects(deleteParts({ ...who, parts: ['stock'] }), /held for open/);
    await assert.rejects(deleteParts({ ...who, password: 'wrong', parts: ['sales'] }), /not correct/);
    assert.equal(await C.sales.countDocuments(), 1);

    await deleteParts({ ...who, parts: ['sales'] });
    assert.equal(await C.sales.countDocuments(), 0);
    assert.equal(await C.books.countDocuments(), 1);
    assert.equal(await C.expenses.countDocuments(), 1);
    assert.equal(await C.financialTransactions.countDocuments(), 1); // only the payment entry went
    assert.equal((await C.inventory.findOne({})).quantityReserved, 0);

    // removing books with "start numbering again" leaves everything else, and only unused numbers restart
    await C.invoiceCounters.insertMany([{ _id: 'seq-sku', lastNumber: 9 }, { _id: 'run-expense', lastNumber: 4 }]);
    await deleteParts({ ...who, parts: ['books', 'counters'] });
    assert.equal(await C.books.countDocuments(), 0);
    assert.equal(await C.inventory.countDocuments(), 0);
    assert.equal(await C.expenses.countDocuments(), 1);
    assert.deepEqual((await C.invoiceCounters.find({}).toArray()).map((x) => x._id), ['run-expense']);

    await deleteParts({ ...who, parts: ['customers', 'accounts'] });
    assert.equal(await C.users.countDocuments(), 1); // staff stay
    assert.equal(await C.accounts.countDocuments(), 5); // made again
  } finally {
    await db.getDb().dropDatabase();
    await db.closeDB();
  }
});
