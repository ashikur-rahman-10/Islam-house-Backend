import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { normalizePhone } from '../utils/phone.js';

// Adds phoneNormalized to customers created before mobile search existed. Never merges or deletes anything.
await connectDB();
const { customers } = getCollections();
let n = 0;
for await (const c of customers.find({ phoneNormalized: { $exists: false } })) {
  await customers.updateOne({ _id: c._id }, { $set: { phoneNormalized: normalizePhone(c.phone || '') } });
  n += 1;
}
console.log(`Updated ${n} customers.`);
await closeDB();
