import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { buildNameKey, buildSearchKey, buildSearchName, buildSearchText } from '../utils/search.js';

// One-time: makes books and catalog names created before bilingual search searchable. Safe to re-run; changes no other data.
await connectDB();
const c = getCollections();
let books = 0; let names = 0;
for await (const b of c.books.find({})) {
  await c.books.updateOne({ _id: b._id }, { $set: { searchText: buildSearchText(b), searchKey: buildSearchKey(b) } });
  books += 1;
}
for (const col of ['authors', 'translators', 'publishers', 'categories']) {
  for await (const x of c[col].find({})) {
    await c[col].updateOne({ _id: x._id }, { $set: { searchName: buildSearchName(x), searchKey: buildNameKey(x) } });
    names += 1;
  }
}
console.log(`Updated ${books} books and ${names} catalog names.`);
await closeDB();
