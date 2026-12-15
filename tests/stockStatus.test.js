import test from 'node:test';
import assert from 'node:assert/strict';
import { stockStatus } from '../config/stockStatus.js';

test('out, low and ok follow one rule', () => {
  assert.equal(stockStatus(0, 10), 'out');
  assert.equal(stockStatus(-2, 10), 'out');       // oversold / negative still counts as out
  assert.equal(stockStatus(1, 10), 'low');
  assert.equal(stockStatus(10, 10), 'low');       // exactly at the reorder level is low
  assert.equal(stockStatus(11, 10), 'ok');
  assert.equal(stockStatus(5, 0), 'ok');          // no reorder level set: any stock is fine
  assert.equal(stockStatus(undefined, undefined), 'out');
});
