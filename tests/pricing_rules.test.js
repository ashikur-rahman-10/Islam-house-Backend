import test from 'node:test';
import assert from 'node:assert/strict';
import { discountedPrice } from '../utils/priceRules.js';
import { assertNotBelowCost } from '../services/priceFloor.js';
import { planRows, toRecords } from '../services/bookImportService.js';

test('discounted price: whole taka, lifted to the next 5 only when 1-2 taka short', () => {
  assert.equal(discountedPrice(331, 'percent', 10), 300); // 297.9
  assert.equal(discountedPrice(350, 'amount', 52), 300); // 298
  assert.equal(discountedPrice(350, 'amount', 48), 302); // stays 302
  assert.equal(discountedPrice(350, 'amount', 47), 305); // 303
  assert.equal(discountedPrice(350, 'amount', 53), 297);
  assert.equal(discountedPrice(100, 'percent', 1), 99); // rounding must not cancel the discount
  assert.equal(discountedPrice(100, 'amount', 100), null);
  assert.equal(discountedPrice(100, 'amount', 0), null);
});

test('no line may go below cost, the bill discount included', () => {
  const lines = [{ title: 'a', lineTotal: 100, cost: 80 }, { title: 'b', lineTotal: 100, cost: 0 }];
  assert.doesNotThrow(() => assertNotBelowCost(lines, 40));
  assert.throws(() => assertNotBelowCost(lines, 41), /below its cost/);
});

test('the sheet accepts the MRP heading and refuses a price under cost', () => {
  const rows = toRecords([['Title', 'MRP (মুদ্রিত মূল্য)', 'Purchase cost'], ['A', '100', '120']]);
  assert.deepEqual(planRows(rows)[0].errors, ['The price is below the purchase cost']);
});
