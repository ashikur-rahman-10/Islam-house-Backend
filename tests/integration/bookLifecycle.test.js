// Deactivate/archive/activate against a REAL MongoDB. Skipped unless MONGODB_TEST_URI is set.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('activating an item again puts it back on the website', { skip, timeout: 60000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_life_${Date.now()}`;
  const db = await import('../../config/db.js');
  await db.connectDB();
  const books = await import('../../services/bookService.js');
  const b = await books.createBook({ title: 'Lifecycle', sellingPrice: 100, isPublished: true });
  const visible = async () => (await books.listBooks({ q: 'Lifecycle' })).items.length;
  assert.equal(await visible(), 1);

  await books.setBookStatus(b._id, 'inactive');
  assert.equal(await visible(), 0);
  const back = await books.setBookStatus(b._id, 'active');
  assert.equal(back.after.isPublished, true);
  assert.equal(await visible(), 1);

  await books.setBookStatus(b._id, 'archived');
  assert.equal(await visible(), 0);
  await books.setBookStatus(b._id, 'active');
  assert.equal(await visible(), 1);

  await db.getDb().dropDatabase(); await db.closeDB();
});
