import { BSON } from 'mongodb';
import { getCollections, getDb } from '../config/db.js';
import { COLLECTION_NAMES } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { verifyPassword } from '../utils/password.js';
import { STAFF_ROLES } from '../config/permissions.js';
import { logAudit } from './auditService.js';

const { EJSON } = BSON;

// Logins and rate-limit rows are not data: never saved, and wiped on a restore (so everyone signs in again).
const EPHEMERAL = new Set(['employeeSessions', 'loginAttempts', 'invoiceAccessTokens']);
export const BACKUP_COLLECTIONS = COLLECTION_NAMES.filter((n) => !EPHEMERAL.has(n));
export const BACKUP_FORMAT = 'ihp-backup';
const PAGE_BYTES = 2_500_000; // every response/request stays well below the 4.5 MB serverless limit

export const RESTORE_PHRASE = 'RESTORE';
export const CLEAR_PHRASE = 'DELETE ALL DATA';

/** The person must type their own password again before anything destructive happens */
export async function confirmPassword(user, password) {
  const row = await getCollections().users.findOne({ _id: user._id }, { projection: { passwordHash: 1 } });
  if (!row?.passwordHash || !(await verifyPassword(String(password || ''), row.passwordHash))) throw new AppError(403, 'Your password is not correct');
}

export async function backupOverview() {
  const db = getDb();
  const counts = await Promise.all(BACKUP_COLLECTIONS.map(async (name) => ({ name, count: await db.collection(name).estimatedDocumentCount() })));
  return { format: BACKUP_FORMAT, version: 1, collections: counts, createdAt: new Date().toISOString() };
}

/** One slice of one collection, as canonical EJSON so ObjectIds and dates survive the round trip. `done` = nothing left. */
export async function exportPage(name, skip) {
  if (!BACKUP_COLLECTIONS.includes(name)) throw new AppError(404, 'Unknown collection');
  const cursor = getDb().collection(name).find({}).sort({ _id: 1 }).skip(skip);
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
export async function restoreStart({ user, password, confirm }) {
  if (confirm !== RESTORE_PHRASE) throw new AppError(400, `Type ${RESTORE_PHRASE} to confirm`);
  await confirmPassword(user, password);
  const db = getDb();
  // the accounts (users) stay until the end: the person doing the restore must remain signed in while the pieces arrive
  for (const name of BACKUP_COLLECTIONS) if (name !== 'users') await db.collection(name).deleteMany({});
}

export async function restoreChunk({ collection, docs }) {
  if (!BACKUP_COLLECTIONS.includes(collection)) throw new AppError(400, `"${collection}" is not a data collection`);
  if (!Array.isArray(docs)) throw new AppError(400, 'docs must be a list');
  if (!docs.length) return { inserted: 0 };
  const real = docs.map((d) => EJSON.deserialize(d, { relaxed: false }));
  if (collection === 'users') {
    // accounts are put back one by one (replace or add), never wiped first
    await getDb().collection('users').bulkWrite(real.map((d) => ({ replaceOne: { filter: { _id: d._id }, replacement: d, upsert: true } })), { ordered: false });
  } else {
    await getDb().collection(collection).insertMany(real, { ordered: false });
  }
  return { inserted: real.length };
}

export async function restoreFinish({ user, counts, userIds }) {
  const db = getDb();
  if (Array.isArray(userIds) && userIds.length) {
    // accounts that are not in the backup are removed now (if that includes you, you sign in again with one that is)
    const keep = userIds.map((x) => EJSON.deserialize(x, { relaxed: false }));
    await db.collection('users').deleteMany({ _id: { $nin: keep } });
  }
  for (const name of EPHEMERAL) await db.collection(name).deleteMany({}); // everyone must sign in again
  await logAudit({ actorId: user._id, action: 'data.restored', entityType: 'system', after: { collections: counts } });
}

/**
 * Clear all business data (sales, products, customers, money, suppliers, numbering...) for a fresh start.
 * Kept: staff accounts, settings, permission presets and the audit log. Accounts stay but start from zero again.
 */
export async function clearAllData({ user, password, confirm }) {
  if (confirm !== CLEAR_PHRASE) throw new AppError(400, `Type ${CLEAR_PHRASE} to confirm`);
  await confirmPassword(user, password);
  const db = getDb();
  const KEEP = new Set(['users', 'employeeSessions', 'settings', 'roleTemplates', 'auditLogs']); // sessions stay so you are not signed out
  const result = {};
  for (const name of COLLECTION_NAMES) {
    if (KEEP.has(name)) continue;
    result[name] = (await db.collection(name).deleteMany({})).deletedCount;
  }
  result.customerLogins = (await db.collection('users').deleteMany({ role: { $nin: STAFF_ROLES } })).deletedCount;
  await db.collection('settings').deleteMany({ _id: 'expense-categories' }); // custom expense categories are data too
  await logAudit({ actorId: user._id, action: 'data.cleared', entityType: 'system', after: { deleted: result } });
  return result;
}
