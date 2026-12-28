import { BSON } from 'mongodb';
import { getCollections, getDb } from '../config/db.js';
import { COLLECTION_NAMES } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { verifyPassword } from '../utils/password.js';
import { STAFF_ROLES } from '../config/permissions.js';
import { logAudit } from './auditService.js';
import { ensureDefaults } from './defaultsService.js';
import { lastChange, rangeFilter } from './backupRange.js';
import { firebaseAuth } from '../config/firebaseAdmin.js';

const { EJSON } = BSON;

// Logins and rate-limit rows are not data: never saved, and wiped on a restore (so everyone signs in again).
const EPHEMERAL = new Set(['employeeSessions', 'loginAttempts']);
export const BACKUP_COLLECTIONS = COLLECTION_NAMES.filter((n) => !EPHEMERAL.has(n));
export const BACKUP_FORMAT = 'ihp-backup';

// What a person can choose to back up (and what a file may contain). Every data collection belongs to exactly one group.
const GROUP_DEFS = [
  ['users', 'Users (staff and customer logins)', ['users']],
  ['customers', 'Customers', ['customers', 'supportRequests']],
  ['catalog', 'Books / products and catalog', ['books', 'authors', 'publishers', 'categories', 'translators', 'editors', 'banners']],
  ['stock', 'Stock and inventory', ['warehouses', 'inventory', 'inventoryBatches', 'stockMovements', 'damagedStock']],
  ['sales', 'Invoices, sales, returns and quotations', ['sales', 'historicalSales', 'payments', 'returns', 'orders', 'quotations', 'invoiceAccessTokens']],
  ['suppliers', 'Suppliers, vendor bills, payments and purchases', ['suppliers', 'supplierBills', 'supplierPayments', 'purchases', ...COLLECTION_NAMES.filter((n) => /production/i.test(n))]],
  ['money', 'Expenses, payment accounts and transactions', ['expenses', 'accounts', 'financialTransactions']],
  ['settings', 'Settings and permission presets', ['settings', 'roleTemplates']],
  ['migration', 'Records imported from the old software', ['migrationImports']],
  ['counters', 'Number counters (invoice, payment, expense numbers)', ['invoiceCounters']],
  ['audit', 'Audit log', ['auditLogs']],
];
const named = new Set(GROUP_DEFS.flatMap(([, , c]) => c));
const leftovers = BACKUP_COLLECTIONS.filter((n) => !named.has(n));
export const BACKUP_GROUPS = [...GROUP_DEFS, ...(leftovers.length ? [['other', 'Other data', leftovers]] : [])]
  .map(([id, label, collections]) => ({ id, label, collections: collections.filter((n) => BACKUP_COLLECTIONS.includes(n)) }))
  .filter((g) => g.collections.length);
const PAGE_BYTES = 2_500_000; // every response/request stays well below the 4.5 MB serverless limit

export const RESTORE_PHRASE = 'RESTORE';
export const CLEAR_PHRASE = 'DELETE ALL DATA';

const REAUTH_WINDOW_MS = 5 * 60 * 1000;

/** True when `decoded` is a Google sign-in of the SAME person made in the last 5 minutes (not just an old session) */
export function isFreshLogin(decoded, uid, now = Date.now()) {
  return !!decoded && decoded.uid === uid && typeof decoded.auth_time === 'number' && now - decoded.auth_time * 1000 <= REAUTH_WINDOW_MS && decoded.auth_time * 1000 <= now + 60_000;
}

/** How this person proves it is really them before anything destructive: password (employee login) or a fresh Google sign-in (Google login) */
export const confirmWith = (authType) => (authType === 'employee' ? 'password' : 'google');

export async function confirmIdentity({ user, authType, firebase, password, reauthToken }) {
  if (authType === 'employee') {
    const row = await getCollections().users.findOne({ _id: user._id }, { projection: { passwordHash: 1 } });
    if (!row?.passwordHash || !(await verifyPassword(String(password || ''), row.passwordHash))) throw new AppError(403, 'Your password is not correct');
    return;
  }
  let decoded = null;
  try {
    decoded = reauthToken ? await firebaseAuth().verifyIdToken(String(reauthToken)) : null;
  } catch {
    decoded = null;
  }
  if (!isFreshLogin(decoded, firebase?.uid)) throw new AppError(403, 'Please confirm with Google again (a fresh Google sign-in is needed)');
}

export async function backupOverview() {
  const db = getDb();
  const counts = await Promise.all(BACKUP_COLLECTIONS.map(async (name) => ({ name, count: await db.collection(name).estimatedDocumentCount() })));
  const by = new Map(counts.map((c) => [c.name, c.count]));
  const groups = BACKUP_GROUPS.map((g) => ({ ...g, count: g.collections.reduce((t, n) => t + (by.get(n) || 0), 0) }));
  return { format: BACKUP_FORMAT, version: 1, collections: counts, groups, createdAt: new Date().toISOString() };
}

/** One slice of one collection, as canonical EJSON so ObjectIds and dates survive the round trip. `done` = nothing left. */
export async function exportPage(name, skip, range) {
  if (!BACKUP_COLLECTIONS.includes(name)) throw new AppError(404, 'Unknown collection');
  const cursor = getDb().collection(name).find(rangeFilter(name, range)).sort({ _id: 1 }).skip(skip);
  const docs = [];
  let bytes = 0;
  let done = true;
  for await (const d of cursor) {
    const e = EJSON.serialize(d, { relaxed: false });
    bytes += JSON.stringify(e).length;
    docs.push(e);
    if (bytes > PAGE_BYTES) { done = false; break; }
  }
  await cursor.close();
  return { docs, next: skip + docs.length, done };
}

/** Start of a restore: after the checks, every data collection is emptied; the file's data is then sent in pieces. */
export async function restoreStart({ confirm, collections, merge = false, ...who }) {
  if (confirm !== RESTORE_PHRASE) throw new AppError(400, `Type ${RESTORE_PHRASE} to confirm`);
  if (!Array.isArray(collections) || !collections.length) throw new AppError(400, 'The file has no data to restore');
  const bad = collections.find((n) => !BACKUP_COLLECTIONS.includes(n));
  if (bad) throw new AppError(400, `"${bad}" is not a data collection`);
  await confirmIdentity(who);
  const db = getDb();
  if (merge) return; // a date-wise file only adds and updates: nothing is emptied
  // ONLY what the file contains is replaced (a partial backup never touches the rest).
  // The accounts (users) stay until the end: the person doing the restore must remain signed in while the pieces arrive.
  for (const name of collections) if (name !== 'users') await db.collection(name).deleteMany({});
}

export async function restoreChunk({ collection, docs, merge = false }) {
  if (!BACKUP_COLLECTIONS.includes(collection)) throw new AppError(400, `"${collection}" is not a data collection`);
  if (!Array.isArray(docs)) throw new AppError(400, 'docs must be a list');
  if (!docs.length) return { inserted: 0 };
  const real = docs.map((d) => EJSON.deserialize(d, { relaxed: false }));
  if (merge) return mergeDocs(collection, real);
  if (collection === 'users') {
    await keepPasswords(real);
    // accounts are put back one by one (replace or add), never wiped first
    await getDb().collection('users').bulkWrite(real.map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })), { ordered: false });
  } else {
    // a default made while the restore was running gives way to the one in the file
    if (collection === 'warehouses' || collection === 'accounts') await getDb().collection(collection).deleteMany({ auto: true, _id: { $nin: real.map((d) => d._id) } });
    await getDb().collection(collection).insertMany(real, { ordered: false });
  }
  return { inserted: real.length };
}

// a file without password hashes must never wipe the passwords that are saved
async function keepPasswords(docs) {
  const missing = docs.filter((d) => !d.passwordHash);
  if (!missing.length) return;
  const saved = await getDb().collection('users').find({ _id: { $in: missing.map((d) => d._id) }, passwordHash: { $exists: true } }, { projection: { passwordHash: 1 } }).toArray();
  const hashes = new Map(saved.map((d) => [String(d._id), d.passwordHash]));
  for (const d of missing) if (hashes.has(String(d._id))) d.passwordHash = hashes.get(String(d._id));
}

// Date-wise restore: missing records are added, a record is replaced only when the file's copy changed later. Nothing is deleted.
async function mergeDocs(collection, docs) {
  const col = getDb().collection(collection);
  if (collection === 'invoiceCounters') { // numbering only ever moves forward
    for (const { _id, lastNumber = 0, ...rest } of docs) await col.updateOne({ _id }, { $max: { lastNumber }, $setOnInsert: rest }, { upsert: true });
    return { inserted: docs.length, skipped: 0 };
  }
  // a warehouse or account made automatically, and not used yet, gives way to the one in the file
  if (collection === 'warehouses' && !(await getDb().collection('inventory').findOne({}))) await col.deleteMany({ auto: true, _id: { $nin: docs.map((d) => d._id) } });
  if (collection === 'accounts' && !(await getDb().collection('financialTransactions').findOne({}))) await col.deleteMany({ auto: true, _id: { $nin: docs.map((d) => d._id) } });
  const saved = new Map((await col.find({ _id: { $in: docs.map((d) => d._id) } }).toArray()).map((d) => [String(d._id), d]));
  const newer = docs.filter((d) => saved.has(String(d._id)) && lastChange(d) > lastChange(saved.get(String(d._id))));
  const fresh = docs.filter((d) => !saved.has(String(d._id)));
  if (collection === 'users') await keepPasswords(newer);
  const ops = [...fresh.map((d) => ({ insertOne: { document: d } })), ...newer.map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d } }))];
  let skipped = 0;
  if (ops.length) {
    try { await col.bulkWrite(ops, { ordered: false }); } catch (e) {
      if (!e.writeErrors) throw e;
      const errors = [e.writeErrors].flat();
      if (errors.some((w) => w.code !== 11000)) throw e;
      skipped = errors.length; // the same number / name is already used by another record
    }
  }
  return { inserted: ops.length - skipped, skipped };
}

export async function restoreFinish({ user, counts, userIds, merge = false }) {
  const db = getDb();
  if (!merge && Array.isArray(userIds) && userIds.length) {
    // accounts that are not in the backup are removed now (if that includes you, you sign in again with one that is)
    const keep = userIds.map((x) => EJSON.deserialize(x, { relaxed: false }));
    await db.collection('users').deleteMany({ _id: { $nin: keep } });
  }
  if (!merge) for (const name of EPHEMERAL) await db.collection(name).deleteMany({}); // everyone must sign in again
  await ensureDefaults(); // the backup may not have had a warehouse or payment accounts
  await logAudit({ actorId: user._id, action: merge ? 'data.merged' : 'data.restored', entityType: 'system', after: { collections: counts } });
}

/**
 * Clear all business data (sales, products, customers, money, suppliers, numbering...) for a fresh start.
 * Kept: staff accounts, settings, permission presets and the audit log. Accounts stay but start from zero again.
 */
export async function clearAllData({ confirm, ...who }) {
  const { user } = who;
  if (confirm !== CLEAR_PHRASE) throw new AppError(400, `Type ${CLEAR_PHRASE} to confirm`);
  await confirmIdentity(who);
  const db = getDb();
  const KEEP = new Set(['users', 'employeeSessions', 'settings', 'roleTemplates', 'auditLogs']); // sessions stay so you are not signed out
  const result = {};
  for (const name of COLLECTION_NAMES) {
    if (KEEP.has(name)) continue;
    result[name] = (await db.collection(name).deleteMany({})).deletedCount;
  }
  result.customerLogins = (await db.collection('users').deleteMany({ role: { $nin: STAFF_ROLES } })).deletedCount;
  await db.collection('settings').deleteMany({ _id: 'expense-categories' }); // custom expense categories are data too
  await ensureDefaults(); // a fresh start still needs a warehouse and payment accounts
  await logAudit({ actorId: user._id, action: 'data.cleared', entityType: 'system', after: { deleted: result } });
  return result;
}
