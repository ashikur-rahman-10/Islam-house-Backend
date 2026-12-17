import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { fillMrp } from '../utils/mrp.js';

// Saves the MRP on every old invoice line that does not have one yet, using the price set on the book today.
// Lines that already have an MRP are never touched. Safe to run again.
await connectDB();
const { sales, books } = getCollections();
const prices = new Map((await books.find({}, { projection: { sellingPrice: 1 } }).toArray()).map((b) => [String(b._id), b.sellingPrice]));
let invoices = 0;
let lines = 0;
for await (const s of sales.find({ items: { $elemMatch: { mrpSnapshot: { $exists: false } } } })) {
  const { changes } = fillMrp(s.items, prices);
  if (!changes.length) continue;
  await sales.updateOne({ _id: s._id }, { $set: Object.fromEntries(changes.map((c) => [`items.${c.index}.mrpSnapshot`, c.mrp])) });
  invoices += 1;
  lines += changes.length;
}
console.log(`MRP saved on ${lines} lines of ${invoices} invoices.`);
await closeDB();
