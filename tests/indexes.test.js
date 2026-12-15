import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Regression: a text index on books makes MongoDB treat the book's own "language" field ("bn") as a text-search
// language override, so inserting any Bangla book fails with "language override unsupported: bn".
test('no text index is created on collections whose documents have a "language" field', () => {
  const src = fs.readFileSync(new URL('../scripts/createIndexes.js', import.meta.url), 'utf8');
  const creating = src.split('export async function createAllIndexes')[0]; // the INDEXES list only
  assert.equal(/['"]text['"]/.test(creating), false);
  assert.match(src, /dropIndex\('title_text'\)/); // old databases get cleaned up
});
