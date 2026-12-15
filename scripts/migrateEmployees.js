// Safe, repeatable migration for the employee login system. Changes nothing unless you pass --apply.
//   node scripts/migrateEmployees.js            -> shows what it WOULD do
//   node scripts/migrateEmployees.js --apply    -> does it
// 1. every employee gets tokenVersion 0 (only where missing)
// 2. old sales and returns get an employeeSnapshot (who processed it), taken from the employee record as it is today
// 3. old audit logs get an actorSnapshot
// It never deletes or overwrites anything that already has a value. Run `npm run indexes` after it.
import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { STAFF_ROLES } from '../config/permissions.js';

const apply = process.argv.includes('--apply');
const snap = (u) => ({ employeeId: u._id, name: u.name, username: u.username || null, role: u.role });

async function backfill(col, field, idField, byId, label) {
  const filter = { [field]: { $exists: false }, [idField]: { $ne: null } };
  const total = await col.countDocuments(filter);
  console.log(`${label}: ${total} record(s) need ${field}`);
  if (!apply || !total) return;
  let done = 0;
  const cursor = col.find(filter).project({ [idField]: 1 });
  for await (const doc of cursor) {
    const u = byId.get(String(doc[idField]));
    if (!u) continue; // actor no longer in the users collection: leave the record alone
    await col.updateOne({ _id: doc._id, [field]: { $exists: false } }, { $set: { [field]: snap(u) } });
    done += 1;
  }
  console.log(`  -> ${done} updated`);
}

async function main() {
  await connectDB();
  const { users, sales, returns, auditLogs } = getCollections();
  console.log(apply ? 'APPLYING changes\n' : 'DRY RUN (nothing is changed). Add --apply to do it.\n');
  const all = await users.find({}).project({ name: 1, username: 1, role: 1, tokenVersion: 1 }).toArray();
  const byId = new Map(all.map((u) => [String(u._id), u]));
  const missingTv = await users.countDocuments({ role: { $in: STAFF_ROLES }, tokenVersion: { $exists: false } });
  console.log(`employees without tokenVersion: ${missingTv}`);
  if (apply && missingTv) console.log(`  -> ${(await users.updateMany({ role: { $in: STAFF_ROLES }, tokenVersion: { $exists: false } }, { $set: { tokenVersion: 0 } })).modifiedCount} updated`);
  await backfill(sales, 'employeeSnapshot', 'createdBy', byId, 'sales');
  await backfill(returns, 'employeeSnapshot', 'createdBy', byId, 'returns');
  await backfill(auditLogs, 'actorSnapshot', 'actorId', byId, 'audit logs');
  await closeDB();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
