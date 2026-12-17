import test from 'node:test';
import assert from 'node:assert/strict';
import { fillMrp } from '../utils/mrp.js';

const prices = new Map([['a', 325], ['b', 100]]);

test('old lines get the book price; lines that already have an MRP are never changed', () => {
  const { items, changes } = fillMrp([
    { bookId: 'a', unitPrice: 120 },                 // old invoice line
    { bookId: 'b', unitPrice: 90, mrpSnapshot: 150 }, // already fixed at sale time
  ], prices);
  assert.equal(items[0].mrpSnapshot, 325);
  assert.equal(items[1].mrpSnapshot, 150);
  assert.deepEqual(changes, [{ index: 0, mrp: 325 }]);
});

test('a later price change cannot move an MRP that is already saved', () => {
  const saved = [{ bookId: 'a', unitPrice: 120, mrpSnapshot: 325 }];
  const { items, changes } = fillMrp(saved, new Map([['a', 999]]));
  assert.equal(items[0].mrpSnapshot, 325);
  assert.equal(changes.length, 0);
});

test('a deleted book leaves the line as it is', () => {
  const { items, changes } = fillMrp([{ bookId: 'zzz', unitPrice: 50 }], prices);
  assert.equal(items[0].mrpSnapshot, undefined);
  assert.equal(changes.length, 0);
});
