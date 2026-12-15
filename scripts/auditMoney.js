// READ-ONLY money check. Looks at every invoice, online order and the stock, and lists numbers that do not add up.
// It changes nothing. Run it on your computer against the real database:
//   node scripts/auditMoney.js
import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { auditSale, auditOrder, notesForSale } from '../services/moneyAudit.js';
import { round2 } from '../services/financeMath.js';

const group = (rows, key) => { const m = new Map(); for (const r of rows) { const k = String(r[key]); (m.get(k) || m.set(k, []).get(k)).push(r); } return m; };

async function main() {
  await connectDB();
  const { sales, orders, payments, returns } = getCollections();
  const [pay, ret] = await Promise.all([
    payments.find({ invoiceId: { $ne: null } }).project({ invoiceId: 1, amount: 1, paymentType: 1, verificationStatus: 1 }).toArray(),
    returns.find({}).project({ invoiceId: 1, totalRefund: 1, status: 1 }).toArray(),
  ]);
  const payBy = group(pay, 'invoiceId'); const retBy = group(ret, 'invoiceId');

  const found = new Map(); const examples = []; const notes = [];
  let n = 0; let billed = 0; let paid = 0; let due = 0;
  for await (const s of sales.find({})) {
    n += 1; billed += s.grandTotal || 0; paid += s.paidAmount || 0; due += s.dueAmount || 0;
    for (const i of auditSale(s, { payments: payBy.get(String(s._id)) || [], returns: retBy.get(String(s._id)) || [] })) {
      found.set(i.code, (found.get(i.code) || 0) + 1);
      if (examples.length < 25) examples.push(`  ${s.invoiceNumber || s._id}  [${i.code}] ${i.message}: expected ${i.expected}, stored ${i.actual}`);
    }
    for (const t of notesForSale(s)) notes.push(`  ${s.invoiceNumber}: ${t}`);
  }
  let on = 0;
  for await (const o of orders.find({})) {
    on += 1;
    for (const i of auditOrder(o)) {
      found.set(`ORDER_${i.code}`, (found.get(`ORDER_${i.code}`) || 0) + 1);
      if (examples.length < 25) examples.push(`  ${o.orderNumber}  [${i.code}] ${i.message}: expected ${i.expected}, stored ${i.actual}`);
    }
  }

  console.log(`Checked ${n} invoices and ${on} online orders.`);
  console.log(`Invoices: billed ${round2(billed)}, paid ${round2(paid)}, due ${round2(due)}\n`);
  if (!found.size) console.log('MONEY: every invoice and order adds up. No mismatch found.');
  else {
    console.log('MISMATCHES FOUND:');
    for (const [code, count] of found) console.log(`  ${code}: ${count}`);
    console.log('\nFirst examples:'); examples.forEach((e) => console.log(e));
  }
  if (notes.length) { console.log(`\nNOTES (not errors) - ${notes.length}:`); notes.slice(0, 10).forEach((t) => console.log(t)); }

  try {
    const { checkConsistency } = await import('../services/batchService.js');
    const bad = await checkConsistency();
    console.log(bad.length ? `\nSTOCK: ${bad.length} item(s) where the stock total does not match its batches:` : '\nSTOCK: stock totals match their batches.');
    bad.slice(0, 15).forEach((b) => console.log('  ', JSON.stringify(b)));
  } catch (e) { console.log('\nSTOCK check skipped:', e.message); }
  await closeDB();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
