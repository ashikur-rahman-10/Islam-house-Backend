import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync } from 'node:zlib';

const URI = process.env.MONGODB_TEST_URI;
const skip = URI ? false : 'set MONGODB_TEST_URI (replica set / Atlas) to run integration tests';

test('date-wise export merges back, monthly mail goes once, categories can be renamed', { skip, timeout: 120000 }, async () => {
  process.env.MONGODB_URI = URI;
  process.env.DB_NAME = `ihp_backup_${Date.now()}`;
  const db = await import('../../config/db.js');
  const { createAllIndexes } = await import('../../scripts/createIndexes.js');
  await db.connectDB();
  await createAllIndexes();
  const C = db.getCollections();
  const { exportPage, restoreStart, restoreChunk, restoreFinish } = await import('../../services/backupService.js');
  const { runMonthlyBackup } = await import('../../services/monthlyBackupService.js');
  const { renameCategory, listCategories, addCategory } = await import('../../services/expenseService.js');
  const { hashPassword } = await import('../../utils/password.js');
  try {
    const nov = new Date('2026-11-10T06:00:00Z');
    const oct = new Date('2026-10-10T06:00:00Z');
    await C.sales.insertMany([{ invoiceNumber: 'OCT', createdAt: oct, dueAmount: 5 }, { invoiceNumber: 'NOV', createdAt: nov, dueAmount: 5 }, { invoiceNumber: 'OLD-PAID-IN-NOV', createdAt: oct, updatedAt: nov, dueAmount: 0 }]);
    await C.books.insertOne({ title: 'b', sku: 's', slug: 's', createdAt: oct });
    const page = await exportPage('sales', 0, { from: '2026-11-01', to: '2026-11-30' });
    assert.deepEqual(page.docs.map((d) => d.invoiceNumber).sort(), ['NOV', 'OLD-PAID-IN-NOV']);
    assert.equal((await exportPage('books', 0, { from: '2026-11-01', to: '2026-11-30' })).docs.length, 1); // lists are whole

    // merge: a lost record returns, a newer one in the database is kept, nothing else is deleted
    await C.sales.deleteOne({ invoiceNumber: 'NOV' });
    await C.sales.updateOne({ invoiceNumber: 'OLD-PAID-IN-NOV' }, { $set: { dueAmount: 99, updatedAt: new Date('2026-12-01') } });
    const boss = (await C.users.insertOne({ role: 'super_admin', status: 'active', passwordHash: await hashPassword('Zx9!qLmN4vRt'), createdAt: oct })).insertedId;
    const who = { user: { _id: boss }, authType: 'employee', password: 'Zx9!qLmN4vRt' };
    await restoreStart({ ...who, confirm: 'RESTORE', collections: ['sales'], merge: true });
    assert.equal(await C.sales.countDocuments(), 2);
    await restoreChunk({ collection: 'sales', docs: page.docs, merge: true });
    await restoreFinish({ user: who.user, counts: {}, merge: true });
    assert.equal(await C.sales.countDocuments(), 3);
    assert.equal((await C.sales.findOne({ invoiceNumber: 'OLD-PAID-IN-NOV' })).dueAmount, 99);

    // monthly mail: last month only, once, without login accounts; a failure is tried again
    const sent = [];
    const config = { configured: true, user: 'a@b.c', to: 'd@e.f' };
    const send = async (_c, m) => sent.push(m);
    const run = (extra) => runMonthlyBackup({ config, send, today: '2026-12-01', ...extra });
    assert.equal((await run({ send: async () => { throw new Error('smtp down'); } })).reason, 'failed');
    assert.equal((await run()).month, '2026-11');
    assert.equal((await run()).reason, 'already-sent');
    assert.equal(sent.length, 1);
    const file = JSON.parse(gunzipSync(sent[0].attachments[0].content));
    assert.equal(file.mode, 'range');
    assert.ok(!file.collections.users);
    assert.ok(file.collections.sales.some((s) => s.invoiceNumber === 'NOV'));

    // categories
    const user = { _id: boss, role: 'super_admin' };
    await addCategory({ user, name: 'Transpot' });
    await C.expenses.insertMany([{ expenseNumber: '1', category: 'transpot' }, { expenseNumber: '2', category: 'rent' }]);
    await assert.rejects(renameCategory({ user, from: 'transpot', to: 'transport' }), /already exists/);
    assert.equal((await renameCategory({ user, from: 'transpot', to: 'transport', merge: true })).moved, 1);
    await renameCategory({ user, from: 'rent', to: 'house rent' });
    const names = (await listCategories(user)).categories;
    assert.ok(names.includes('house rent') && !names.includes('rent') && !names.includes('transpot'));
    assert.equal(await C.expenses.countDocuments({ category: 'house rent' }), 1);
  } finally {
    await db.getDb().dropDatabase();
    await db.closeDB();
  }
});
