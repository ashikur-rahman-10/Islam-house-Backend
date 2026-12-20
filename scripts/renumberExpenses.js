// One-time tidy-up: old expense numbers like EXP-2026-000003 become EXP-26-003 (the counter keeps running across years).
//   node scripts/renumberExpenses.js          -> only shows what would change
//   node scripts/renumberExpenses.js --apply  -> does it
import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';

const apply = process.argv.includes('--apply');
await connectDB();
const { expenses, invoiceCounters } = getCollections();
const old = await expenses.find({ expenseNumber: /^EXP-\d{4}-\d+$/ }).sort({ createdAt: 1 }).toArray();
let max = 0;
const taken = new Set((await expenses.find({}, { projection: { expenseNumber: 1 } }).toArray()).map((e) => e.expenseNumber));
for (const e of old) {
  const [, year, n] = e.expenseNumber.match(/^EXP-(\d{4})-(\d+)$/);
  const next = `EXP-${year.slice(-2)}-${String(Number(n)).padStart(3, '0')}`;
  if (taken.has(next)) { console.log(`SKIP  ${e.expenseNumber} -> ${next} (already used)`); continue; }
  console.log(`${apply ? 'RENAME' : 'would rename'}  ${e.expenseNumber} -> ${next}`);
  max = Math.max(max, Number(n));
  taken.add(next);
  if (apply) await expenses.updateOne({ _id: e._id }, { $set: { expenseNumber: next, previousExpenseNumber: e.expenseNumber } });
}
if (apply && max) await invoiceCounters.updateOne({ _id: 'run-expense' }, { $max: { lastNumber: max }, $setOnInsert: { prefix: 'EXP' } }, { upsert: true });
console.log(old.length ? `${old.length} old number(s) ${apply ? 'processed' : 'found (run with --apply to change them)'}` : 'Nothing to change');
await closeDB();
