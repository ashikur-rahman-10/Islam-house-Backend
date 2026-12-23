import { getCollections } from '../config/db.js';
import { directImageUrl } from '../utils/imageLink.js';

/** Items saved earlier with a Drive share link get the picture address. Safe to run again: fixed links no longer match. */
export async function fixDriveCovers() {
  const { books } = getCollections();
  const rows = await books.find({ coverImages: /(drive|docs)\.google\.com\/(u\/\d+\/)?(file\/d\/|open\?|uc\?)/i }, { projection: { coverImages: 1 } }).toArray();
  if (rows.length) {
    await books.bulkWrite(rows.map((b) => ({ updateOne: { filter: { _id: b._id }, update: { $set: { coverImages: b.coverImages.map(directImageUrl) } } } })));
  }
  return rows.length;
}
