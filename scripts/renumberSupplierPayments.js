// One-time tidy-up: old vendor payment numbers like SPAY-2026-000002 become SPAY-26-002 (the counter keeps running across years).
//   node scripts/renumberSupplierPayments.js          -> only shows what would change
//   node scripts/renumberSupplierPayments.js --apply  -> does it
import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';

const apply = process.argv.includes('--apply');
await connectDB();
const { supplierPayments, invoiceCounters } = getCollections();
const old = await supplierPayments.find({ paymentNumber: /^(SPAY|VPAY)-\d{4}-\d+$/ }).sort({ createdAt: 1 }).toArray();
const taken = new Set((await supplierPayments.find({}, { projection: { paymentNumber: 1 } }).toArray()).map((p) => p.paymentNumber));
let max = 0;
for (const p of old) {
  const [, , year, n] = p.paymentNumber.match(/^(SPAY|VPAY)-(\d{4})-(\d+)$/);
  const next = `SPAY-${year.slice(-2)}-${String(Number(n)).padStart(3, '0')}`;
  if (taken.has(next)) { console.log(`SKIP  ${p.paymentNumber} -> ${next} (already used)`); continue; }
  console.log(`${apply ? 'RENAME' : 'would rename'}  ${p.paymentNumber} -> ${next}`);
  max = Math.max(max, Number(n));
  taken.add(next);
  if (apply) await supplierPayments.updateOne({ _id: p._id }, { $set: { paymentNumber: next, previousPaymentNumber: p.paymentNumber } });
}
// any VPAY-26-nnn made by a test build also goes back to the SPAY name
const test = await supplierPayments.find({ paymentNumber: /^VPAY-\d{2}-\d+$/ }).toArray();
for (const p of test) {
  const next = p.paymentNumber.replace(/^VPAY-/, 'SPAY-');
  if (taken.has(next)) { console.log(`SKIP  ${p.paymentNumber} -> ${next} (already used)`); continue; }
  console.log(`${apply ? 'RENAME' : 'would rename'}  ${p.paymentNumber} -> ${next}`);
  taken.add(next);
  if (apply) await supplierPayments.updateOne({ _id: p._id }, { $set: { paymentNumber: next, previousPaymentNumber: p.paymentNumber } });
}
if (apply) await invoiceCounters.updateOne({ _id: 'run-supplier-payment' }, { $max: { lastNumber: max }, $set: { prefix: 'SPAY' } }, { upsert: true });
console.log(old.length + test.length ? `${old.length + test.length} number(s) ${apply ? 'processed' : 'found (run with --apply to change them)'}` : 'Nothing to change');
await closeDB();
