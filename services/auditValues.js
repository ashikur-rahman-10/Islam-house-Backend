// A record written out the way a person reads it (field name -> text), saved with the audit entry
// so the report can show every value before and after a change.
import { getCollections } from '../config/db.js';

const yesNo = (v) => (v ? 'Yes' : 'No');
const list = (ids, names) => (ids || []).map((id) => names.get(String(id)) || '').filter(Boolean).join(', ');
const address = (c) => (c.addresses || []).map((a) => [a.address, a.area].filter(Boolean).join(', ')).filter(Boolean).join(' | ');
const text = (v) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
const clean = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, text(v)]));

/** books as field -> text; the names of writers, categories ... are looked up once for all of them */
export async function bookValues(books) {
  const c = getCollections();
  const namesOf = async (col, ids) => {
    const wanted = ids.filter(Boolean);
    const rows = wanted.length ? await c[col].find({ _id: { $in: wanted } }, { projection: { name: 1 } }).toArray() : [];
    return new Map(rows.map((r) => [String(r._id), r.name]));
  };
  const all = (key) => books.flatMap((b) => b?.[key] || []);
  const [authors, translators, editors, categories, publishers, inner] = await Promise.all([
    namesOf('authors', all('authorIds')), namesOf('translators', all('translatorIds')), namesOf('editors', all('editorIds')),
    namesOf('categories', all('categoryIds')), namesOf('publishers', books.map((b) => b?.publisherId)),
    (async () => {
      const ids = books.flatMap((b) => (b?.components || []).map((x) => x.bookId));
      const rows = ids.length ? await c.books.find({ _id: { $in: ids } }, { projection: { title: 1 } }).toArray() : [];
      return new Map(rows.map((r) => [String(r._id), r.title]));
    })(),
  ]);
  return books.map((b) => b && clean({
    'Name': b.title, 'Other-language name': b.titleAlt, 'Search spellings': b.keywords, 'SKU': b.sku, 'ISBN / code': b.isbn,
    'MRP': b.sellingPrice, 'Sale price': b.salePrice, 'Discount': b.discountValue ? `${b.discountValue}${b.discountType === 'percent' ? '%' : ' Tk'}` : '',
    'Offer name': b.offer?.name, 'Wholesale price': b.wholesalePrice, 'Purchase cost': b.purchaseCost,
    'Writers': list(b.authorIds, authors), 'Translators': list(b.translatorIds, translators), 'Editors': list(b.editorIds, editors),
    'Publisher': publishers.get(String(b.publisherId)) || '', 'Categories': list(b.categoryIds, categories),
    'Language': b.language, 'Edition': b.edition, 'Pages': b.pages, 'Binding': b.binding, 'Reorder level': b.reorderLevel,
    'Status': b.status || 'active', 'On website': yesNo(b.isPublished), 'Featured': yesNo(b.isFeatured), 'Package / combo': yesNo(b.isPackage),
    'Items in the combo': (b.components || []).map((x) => `${inner.get(String(x.bookId)) || 'item'} x ${x.quantity}`).join(', '),
    'Cover image': (b.coverImages || []).join(' '), 'Description': b.description,
    ...Object.fromEntries(Object.entries(b.attributes || {}).map(([k, v]) => [k, v])),
  }));
}

export const expenseValues = (e) => e && clean({
  'Number': e.expenseNumber, 'Type': e.kind === 'owner_withdrawal' ? 'Owner withdrawal' : 'Business expense', 'Category': e.category,
  'Note': e.description, 'Amount': e.amount, 'Paid from': e.paymentMethod, 'Expense date': e.expenseDate ? new Date(e.expenseDate.getTime() + 6 * 3600000) : '',
  'Reference': e.reference, 'Status': e.status,
});
export const customerValues = (x) => x && clean({ 'Name': x.name, 'Mobile': x.phone, 'Email': x.email, 'Address': address(x), 'Notes': x.notes });
export const supplierValues = (x) => x && clean({ 'Name': x.name, 'Phone': x.phone, 'Address': x.address, 'Opening balance': x.openingBalance, 'Status': x.status, 'Notes': x.notes });
export const nameValues = (x) => x && clean({ 'Name': x.name, 'Other-language name': x.nameAlt, 'Status': x.status, 'About': x.bio, 'Image': x.imageUrl });
