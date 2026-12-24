// Bulk item entry from the Excel format (Settings wording may call the item anything).
// Two steps with the same code: preview (nothing is written) and import. Good rows are saved, bad rows are reported.
import { getCollections } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { buildNameKey, buildSearchName, normalizeSearch } from '../utils/search.js';
import { createBookSchema } from '../validators/schemas.js';
import { buildBookDoc } from './bookService.js';
import { belowCost } from '../utils/priceRules.js';
import { nextSequenceBlock } from './counterService.js';

export const MAX_ROWS = 1000;
const MAX_NAMES = 20;

const HEADERS = {
  sl: ['sl', 'sl no', 'serial'],
  title: ['title'],
  titleAlt: ['name in the other language optional', 'name in the other language', 'other name'],
  keywords: ['extra search spellings'],
  sellingPrice: ['mrp', 'mrp মুদ্রিত মূল্য', 'মুদ্রিত মূল্য', 'selling price'].map((h) => normalizeSearch(h)),
  salePrice: ['sale price'],
  purchaseCost: ['purchase cost', 'purchase cost private'],
  language: ['language'],
  edition: ['edition'],
  pages: ['pages'],
  binding: ['binding'],
  authors: ['authors', 'author', 'writer', 'writers'],
  translators: ['translators', 'translator'],
  categories: ['categories', 'category'],
  image: ['image link', 'image', 'cover image'],
  description: ['description'],
  publisher: ['publisher'],
};
// column in the sheet -> [catalog collection, field on the item]
const LISTS = { authors: ['authors', 'authorIds'], translators: ['translators', 'translatorIds'], categories: ['categories', 'categoryIds'] };

/** an ExcelJS cell value (rich text, hyperlink, formula ...) as plain text */
export function cellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v !== 'object') return String(v).trim();
  if (v.richText) return v.richText.map((p) => p.text).join('').trim();
  if ('result' in v) return cellText(v.result);
  if ('text' in v) return cellText(v.text);
  if (v.hyperlink) return String(v.hyperlink).trim();
  return '';
}

/** rows: array of arrays of plain text, first one is the header. -> [{ row, values }] */
export function toRecords(rows) {
  const head = (rows[0] || []).map((h) => normalizeSearch(h));
  const col = {};
  for (const [field, names] of Object.entries(HEADERS)) {
    const i = head.findIndex((h) => names.includes(h));
    if (i >= 0) col[field] = i;
  }
  const missing = [['title', 'Title'], ['sellingPrice', 'MRP']].filter(([f]) => col[f] === undefined).map(([, l]) => l);
  if (missing.length) throw new AppError(400, `This file does not match the entry format. Missing column: ${missing.join(', ')}`);
  return rows.slice(1).map((r, i) => ({
    row: i + 2,
    values: Object.fromEntries(Object.entries(col).map(([f, c]) => [f, String(r[c] ?? '').trim()])),
  })).filter(({ values }) => Object.entries(values).some(([f, v]) => f !== 'sl' && v)); // a row with only a serial number is empty
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
export function toNumber(text) {
  const t = String(text).replace(/[০-৯]/g, (d) => BN_DIGITS.indexOf(d)).replace(/[,৳\s]|tk\.?|taka/gi, '').replace(/\/[-=]$/, '');
  if (!t) return undefined;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}

export function splitNames(text) {
  const seen = new Map();
  for (const part of String(text || '').split(/[,;|\n،]+/)) {
    const name = part.trim().replace(/\s+/g, ' ');
    const key = normalizeSearch(name);
    if (key && !seen.has(key)) seen.set(key, name);
  }
  return [...seen].map(([key, name]) => ({ key, name }));
}

const LANGUAGES = { bangla: 'bn', bengali: 'bn', 'বাংলা': 'bn', english: 'en', 'ইংরেজি': 'en', arabic: 'ar', 'আরবি': 'ar', urdu: 'ur', 'উর্দু': 'ur' };
const toBinding = (text) => {
  const t = normalizeSearch(text).replace(/ /g, '');
  if (!t) return undefined;
  if (/^(hard|হার্ড)/.test(t)) return 'hardcover';
  if (/^(paper|soft|পেপার)/.test(t)) return 'paperback';
  return 'other';
};
export const bookKey = (title, edition) => `${normalizeSearch(title)}|${normalizeSearch(edition)}`;

/** Checks every row. Pure: no database. existing = Set of bookKey() of the items already saved. */
export function planRows(records, existing = new Set(), { publish = true } = {}) {
  const seen = new Set();
  return records.map(({ row, values: v }) => {
    const errors = []; const warnings = [];
    const data = { title: v.title, isPublished: publish };
    if (!v.title) errors.push('Title is empty');
    for (const [field, label] of [['sellingPrice', 'MRP'], ['salePrice', 'Sale price'], ['purchaseCost', 'Purchase cost'], ['pages', 'Pages']]) {
      const n = toNumber(v[field] ?? '');
      if (Number.isNaN(n)) errors.push(`${label} is not a number: "${v[field]}"`);
      else if (n !== undefined && !(n === 0 && field !== 'sellingPrice')) data[field] = n;
    }
    if (!(data.sellingPrice > 0) && !errors.some((e) => e.startsWith('MRP'))) errors.push('MRP is required');
    if (data.salePrice !== undefined && data.salePrice >= data.sellingPrice) errors.push('Sale price must be lower than the MRP');
    if (belowCost(data.salePrice ?? data.sellingPrice, data.purchaseCost)) errors.push('The price is below the purchase cost');
    for (const f of ['titleAlt', 'keywords', 'edition', 'description']) if (v[f]) data[f] = v[f];
    if (v.language) data.language = LANGUAGES[v.language.toLowerCase()] || v.language.toLowerCase();
    const binding = toBinding(v.binding || '');
    if (binding) data.binding = binding;
    if (v.image) {
      if (/^https?:\/\/\S+$/i.test(v.image)) data.coverImages = [v.image];
      else warnings.push('Image link is not a web link, so it was left out');
    }
    const names = {};
    for (const column of Object.keys(LISTS)) {
      names[column] = splitNames(v[column]);
      if (names[column].length > MAX_NAMES) errors.push(`Too many names in ${column} (max ${MAX_NAMES})`);
    }
    names.publisher = v.publisher ? [{ key: normalizeSearch(v.publisher), name: v.publisher }].filter((x) => x.key) : [];
    if (Object.values(names).flat().some((n) => n.name.length > 150)) errors.push('A name is longer than 150 letters');

    if (!errors.length) {
      const parsed = createBookSchema.shape.body.safeParse(data);
      if (!parsed.success) errors.push(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
    }
    let status = errors.length ? 'error' : 'new';
    if (status === 'new') {
      const key = bookKey(data.title, data.edition);
      if (existing.has(key)) { status = 'duplicate'; warnings.push('Already in the list, so it will be skipped'); }
      else if (seen.has(key)) { status = 'duplicate'; warnings.push('Same title and edition is higher up in this file'); }
      seen.add(key);
    }
    return { row, title: v.title, status, errors, warnings, data, names };
  });
}

export async function readRows(buffer) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw new AppError(400, 'This is not a readable .xlsx file'); }
  const ws = wb.worksheets[0];
  if (!ws) throw new AppError(400, 'The file has no sheet');
  if (ws.actualRowCount > MAX_ROWS + 1) throw new AppError(400, `At most ${MAX_ROWS} rows at a time. Split the file and upload the parts one by one.`);
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (r, n) => {
    const cells = [];
    r.eachCell({ includeEmpty: true }, (c, i) => { cells[i - 1] = cellText(c.value); });
    rows[n - 1] = cells;
  });
  return Array.from(rows, (r) => r || []);
}

// Which names are already in the catalog (either language), per collection: { authors: Map(key -> id) }
async function catalogMaps() {
  const c = getCollections();
  return Object.fromEntries(await Promise.all(['authors', 'translators', 'categories', 'publishers'].map(async (type) => {
    const docs = await c[type].find({}, { projection: { name: 1, nameAlt: 1 } }).toArray();
    const map = new Map();
    for (const d of docs) if (d.nameAlt) map.set(normalizeSearch(d.nameAlt), d._id);
    for (const d of docs) map.set(normalizeSearch(d.name), d._id); // the main name wins over another entry's alternative
    return [type, map];
  })));
}

const typeOf = (column) => (column === 'publisher' ? 'publishers' : LISTS[column][0]);

/** { authors: Map(key -> name) } : the names used by rows that will be saved but not in the catalog yet */
export function missingNames(plan, maps) {
  const out = { authors: new Map(), translators: new Map(), categories: new Map(), publishers: new Map() };
  for (const p of plan.filter((x) => x.status === 'new')) {
    for (const [column, list] of Object.entries(p.names)) {
      const type = typeOf(column);
      for (const { key, name } of list) if (!maps[type].has(key) && !out[type].has(key)) out[type].set(key, name);
    }
  }
  return out;
}

async function createNames(missing, maps) {
  const c = getCollections();
  const now = new Date();
  for (const [type, names] of Object.entries(missing)) {
    if (!names.size) continue;
    // upsert: if someone added the same name a moment ago, it is reused
    await c[type].bulkWrite([...names.values()].map((name) => ({
      updateOne: {
        filter: { name },
        update: { $setOnInsert: { name, searchName: buildSearchName({ name }), searchKey: buildNameKey({ name }), status: 'active', createdAt: now, updatedAt: now } },
        upsert: true,
      },
    })));
    const docs = await c[type].find({ name: { $in: [...names.values()] } }, { projection: { name: 1 } }).toArray();
    for (const d of docs) maps[type].set(normalizeSearch(d.name), d._id);
  }
}

export async function importBooks(buffer, { commit = false, publish = true } = {}) {
  const records = toRecords(await readRows(buffer));
  if (!records.length) throw new AppError(400, 'The file has no filled rows below the header');
  const { books } = getCollections();
  const saved = await books.find({}, { projection: { title: 1, edition: 1 } }).toArray();
  const plan = planRows(records, new Set(saved.map((b) => bookKey(b.title, b.edition))), { publish });
  const maps = await catalogMaps();
  const missing = missingNames(plan, maps);
  const ready = plan.filter((p) => p.status === 'new');
  let created = 0;

  if (commit && ready.length) {
    await createNames(missing, maps);
    const first = await nextSequenceBlock('sku', ready.length);
    const docs = ready.map((p, i) => {
      const data = { ...p.data };
      for (const [column, [type, field]] of Object.entries(LISTS)) data[field] = p.names[column].map((n) => maps[type].get(n.key));
      data.publisherId = p.names.publisher.length ? maps.publishers.get(p.names.publisher[0].key) : null;
      return buildBookDoc(data, `IB-${String(first + i).padStart(6, '0')}`);
    });
    try {
      created = (await books.insertMany(docs, { ordered: false })).insertedCount;
    } catch (e) {
      if (!e.writeErrors) throw e;
      created = e.result?.insertedCount ?? 0;
      for (const w of [e.writeErrors].flat()) {
        const p = ready[w.index];
        p.status = 'error'; p.errors.push('Could not be saved (the code or link is already used)');
      }
    }
  }

  const count = (s) => plan.filter((p) => p.status === s).length;
  return {
    committed: commit,
    summary: { total: plan.length, ready: count('new'), duplicates: count('duplicate'), errors: count('error'), created },
    newNames: Object.fromEntries(Object.entries(missing).map(([k, m]) => [k, [...m.values()]])),
    rows: plan.map(({ row, title, status, errors, warnings, data, names }) => ({
      row, title, status, errors, warnings, sellingPrice: data.sellingPrice ?? null,
      authors: names.authors.map((n) => n.name).join(', '), categories: names.categories.map((n) => n.name).join(', '),
    })),
  };
}
