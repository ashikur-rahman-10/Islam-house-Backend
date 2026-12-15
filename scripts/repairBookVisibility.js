// One-off repair for items that were deactivated/archived and then activated again BEFORE the fix:
// they came back "active" but stayed hidden from the website. Safe by default: prints what it would change.
//   node scripts/repairBookVisibility.js           -> dry run (changes nothing)
//   node scripts/repairBookVisibility.js --apply   -> makes them visible again
// Only touches an item when: it is active, it is hidden, and its last change was that re-activation
// (so an item you deliberately hid afterwards is left alone).
import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { connectDB, closeDB, getCollections } from '../config/db.js';

export async function findStuckItems() {
  const { books, auditLogs } = getCollections();
  const hidden = await books.find({ isPublished: false, $or: [{ status: 'active' }, { status: { $exists: false } }] }).project({ title: 1, sku: 1, updatedAt: 1 }).toArray();
  const stuck = [];
  for (const b of hidden) {
    const last = await auditLogs.find({ entityType: 'book', entityId: b._id, action: 'book.restore' }).sort({ createdAt: -1 }).limit(1).next();
    if (!last || last.after?.isPublished !== false) continue;
    const gap = Math.abs(new Date(b.updatedAt).getTime() - new Date(last.createdAt).getTime());
    if (gap <= 10000) stuck.push(b); // nothing else touched it after the re-activation
  }
  return stuck;
}

async function main() {
  const apply = process.argv.includes('--apply');
  await connectDB();
  const stuck = await findStuckItems();
  if (!stuck.length) console.log('Nothing to repair.');
  for (const b of stuck) console.log(`${apply ? 'FIXING' : 'would fix'}: ${b.sku}  ${b.title}`);
  if (apply && stuck.length) {
    const r = await getCollections().books.updateMany({ _id: { $in: stuck.map((b) => b._id) } }, { $set: { isPublished: true, updatedAt: new Date() } });
    console.log(`Made ${r.modifiedCount} item(s) visible again.`);
  } else if (stuck.length) console.log('\nDry run only. Run again with --apply to fix them.');
  await closeDB();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
