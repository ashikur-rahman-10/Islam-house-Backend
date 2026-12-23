// Clearing or restoring data must never leave the shop without a warehouse or payment accounts.
import test from 'node:test';
import assert from 'node:assert/strict';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('warehouse and accounts come back after the data is removed', { skip, timeout: 120000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_defaults_${Date.now()}`;
  const db = await import('../../config/db.js');
  const { createAllIndexes } = await import('../../scripts/createIndexes.js');
  await db.connectDB();
  await createAllIndexes();
  const C = db.getCollections();
  const { getWarehouseId } = await import('../../services/warehouseService.js');
  const { resolveAccount } = await import('../../services/accountService.js');
  const { restoreChunk, restoreFinish } = await import('../../services/backupService.js');
  const { BSON } = await import('mongodb');
  try {
    const first = await getWarehouseId();
    await C.warehouses.deleteMany({});
    const second = await getWarehouseId();
    assert.notEqual(String(first), String(second));
    assert.equal(await C.warehouses.countDocuments(), 1);

    assert.equal((await db.runInTransaction((session) => resolveAccount('bkash', undefined, { session }))).name, 'bKash');
    assert.equal(await C.accounts.countDocuments(), 5);
    await C.accounts.updateOne({ name: 'bKash' }, { $set: { status: 'inactive' } });
    await assert.rejects(resolveAccount('bkash'), /No active account/); // switched off on purpose stays off

    // a backup's own warehouse replaces the automatic one
    const file = { _id: new BSON.ObjectId(), name: 'Main Warehouse', status: 'active', createdAt: new Date() };
    await restoreChunk({ collection: 'warehouses', docs: [BSON.EJSON.serialize(file, { relaxed: false })] });
    await restoreFinish({ user: { _id: new BSON.ObjectId() }, counts: {} });
    assert.equal(String(await getWarehouseId()), String(file._id));
    assert.equal(await C.warehouses.countDocuments(), 1);
  } finally {
    await db.getDb().dropDatabase();
    await db.closeDB();
  }
});
