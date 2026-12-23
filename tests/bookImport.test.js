import test from 'node:test';
import assert from 'node:assert/strict';
import { bookKey, cellText, missingNames, planRows, splitNames, toNumber, toRecords } from '../services/bookImportService.js';
import { sanitizeBoard, allowedCharts } from '../config/dashboardBoard.js';
import { lastDays, lastMonths } from '../services/dashboardChartsService.js';

const HEAD = ['Sl ', 'Title', 'Name in the other language (optional) ', 'Extra search spellings', 'Selling price', 'Sale price', 'Purchase cost ', 'Language', 'Edition', 'Pages', 'Binding', 'Authors', 'Translators', 'Categories', 'image link ', 'Description', 'Publisher'];
const row = (o) => HEAD.map((h) => o[h.trim()] ?? '');

test('the entry format is read, empty rows are ignored', () => {
  const records = toRecords([HEAD, row({ Sl: '1', Title: 'A', 'Selling price': '100' }), row({ Sl: '2' })]);
  assert.equal(records.length, 1);
  assert.equal(records[0].row, 2);
  assert.throws(() => toRecords([['Foo']]), /Missing column/);
});

test('numbers, names and cells', () => {
  assert.equal(toNumber('৳ ১,২৫০'), 1250);
  assert.equal(toNumber('300/-'), 300);
  assert.ok(Number.isNaN(toNumber('abc')));
  assert.equal(toNumber(''), undefined);
  assert.deepEqual(splitNames('ইমাম নববী, ইবনে কাসীর; ইমাম নববী').map((x) => x.name), ['ইমাম নববী', 'ইবনে কাসীর']);
  assert.equal(cellText({ richText: [{ text: 'Ab' }, { text: 'c' }] }), 'Abc');
  assert.equal(cellText({ text: 'x', hyperlink: 'https://a.b' }), 'x');
  assert.equal(cellText({ formula: 'A1', result: 5 }), '5');
});

test('rows are checked: errors, duplicates and clean data', () => {
  const records = toRecords([HEAD,
    row({ Title: 'Riyad', 'Selling price': '500', 'Sale price': '450', Binding: 'Hardcover', Language: 'বাংলা', Authors: 'X, Y' }),
    row({ Title: 'No price' }),
    row({ Title: 'Bad sale', 'Selling price': '100', 'Sale price': '100' }),
    row({ Title: 'Old', 'Selling price': '10' }),
    row({ Title: 'riyad', 'Selling price': '500' }),
  ]);
  const plan = planRows(records, new Set([bookKey('OLD', '')]));
  assert.deepEqual(plan.map((p) => p.status), ['new', 'error', 'error', 'duplicate', 'duplicate']);
  assert.equal(plan[0].data.binding, 'hardcover');
  assert.equal(plan[0].data.language, 'bn');
  const maps = { authors: new Map([['x', 1]]), translators: new Map(), categories: new Map(), publishers: new Map() };
  assert.deepEqual([...missingNames(plan, maps).authors.values()], ['Y']);
});

test('dashboard board keeps only known widgets, in order; charts follow permissions', () => {
  assert.deepEqual(sanitizeBoard(['net', 'x', 'net', 'topBooks']), ['net', 'topBooks']);
  assert.deepEqual(sanitizeBoard([]), []);
  assert.equal(sanitizeBoard(null), null);
  assert.ok(allowedCharts({ role: 'super_admin' }).length === 9);
  assert.deepEqual(allowedCharts({ role: 'staff' }), []);
  assert.deepEqual(lastDays('2026-03-01', 2), ['2026-02-28', '2026-03-01']);
  assert.deepEqual(lastMonths('2026-01-15', 3), ['2025-11', '2025-12', '2026-01']);
});
