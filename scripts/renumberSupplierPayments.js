// One-time tidy-up: old vendor payment numbers SPAY-26-005 become VPAY-26-005 (so they never look like customer payments, PAY-26-005).
//   node scripts/renumberSupplierPayments.js          -> only shows what would change
//   node scripts/renumberSupplierPayments.js --apply  -> does it
import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';

const apply = process.argv.includes('--apply');
await connectDB();
const { supplierPayments, invoiceCounters } = getCollections();
const old = await supplierPayments.find({ paymentNumber: /^SPAY-/ }).sort({ createdAt: 1 }).toArray();
const taken = new Set((await supplierPayments.find({}, { projection: { paymentNumber: 1 } }).toArray()).map((p) => p.paymentNumber));
for (const p of old) {
  const next = p.paymentNumber.replace(/^SPAY-/, 'VPAY-');
  if (taken.has(next)) { console.log(`SKIP  ${p.paymentNumber} -> ${next} (already used)`); continue; }
  console.log(`${apply ? 'RENAME' : 'would rename'}  ${p.paymentNumber} -> ${next}`);
  taken.add(next);
  if (apply) await supplierPayments.updateOne({ _id: p._id }, { $set: { paymentNumber: next, previousPaymentNumber: p.paymentNumber } });
}
if (apply) await invoiceCounters.updateOne({ _id: 'run-supplier-payment' }, { $set: { prefix: 'VPAY' } });
console.log(old.length ? `${old.length} old number(s) ${apply ? 'processed' : 'found (run with --apply to change them)'}` : 'Nothing to change');
await closeDB();
