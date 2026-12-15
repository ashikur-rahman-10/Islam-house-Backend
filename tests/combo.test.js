import test from 'node:test';
import assert from 'node:assert/strict';
import { isCombo, comboStock, unitsNeeded, componentsProblem } from '../config/combo.js';

const stock = (table) => (id) => table[String(id)];

test('a combo is a package WITH items inside; the old flag alone stays an ordinary item', () => {
  assert.equal(isCombo({ isPackage: true, components: [{ bookId: 'a', quantity: 1 }] }), true);
  assert.equal(isCombo({ isPackage: true, components: [] }), false);
  assert.equal(isCombo({ isPackage: true }), false);
  assert.equal(isCombo({ components: [{ bookId: 'a', quantity: 1 }] }), false);
  assert.equal(isCombo(null), false);
});

test('combo stock = the item that runs out first', () => {
  const comps = [{ bookId: 'a', quantity: 2 }, { bookId: 'b', quantity: 1 }];
  const s = comboStock(comps, stock({ a: { onHand: 9, available: 9 }, b: { onHand: 5, available: 5 } }));
  assert.deepEqual(s, { onHand: 4, available: 4, reserved: 0 });   // 9 of A makes 4 packages (2 each); B allows 5
  const held = comboStock(comps, stock({ a: { onHand: 9, available: 5 }, b: { onHand: 5, available: 5 } }));
  assert.deepEqual(held, { onHand: 4, available: 2, reserved: 2 }); // 4 of A are reserved for orders
  assert.equal(comboStock(comps, stock({ a: { onHand: 1, available: 1 }, b: { onHand: 50, available: 50 } })).available, 0); // one A is not enough for a package
  assert.equal(comboStock(comps, stock({})).available, 0);          // an item with no stock record at all
  assert.equal(comboStock([], stock({})).available, 0);
  assert.equal(comboStock(comps, stock({ a: { onHand: -3, available: -3 }, b: { onHand: 5, available: 5 } })).available, 0); // never negative
});

test('selling packages needs quantity x items from stock', () => {
  const need = unitsNeeded({ components: [{ bookId: 'a', quantity: 2 }, { bookId: 'b', quantity: 3 }] }, 4);
  assert.deepEqual(need, [{ bookId: 'a', quantity: 8 }, { bookId: 'b', quantity: 12 }]);
});

const docs = (...d) => new Map(d.map((x) => [String(x._id), x]));
const ok = { _id: 'a', title: 'A' }; const ok2 = { _id: 'b', title: 'B' };

test('items inside a combo are checked', () => {
  const P = (components, extra = {}) => componentsProblem({ selfId: 'self', components, docsById: docs(ok, ok2, { _id: 'combo', title: 'C', isPackage: true, components: [{ bookId: 'a', quantity: 1 }] }, { _id: 'old', title: 'Old', status: 'archived' }), ...extra });
  assert.equal(P([{ bookId: 'a', quantity: 2 }, { bookId: 'b', quantity: 1 }]), null);
  assert.match(P([{ bookId: 'a', quantity: 0 }]), /quantity/);
  assert.match(P([{ bookId: 'a', quantity: 1.5 }]), /quantity/);
  assert.match(P([{ bookId: 'a', quantity: 1 }, { bookId: 'a', quantity: 2 }]), /twice/);
  assert.match(P([{ bookId: 'self', quantity: 1 }]), /itself/);
  assert.match(P([{ bookId: 'ghost', quantity: 1 }]), /does not exist/);
  assert.match(P([{ bookId: 'combo', quantity: 1 }]), /itself a combo/);   // no combo inside a combo
  assert.match(P([{ bookId: 'old', quantity: 1 }]), /archived/);
  assert.match(P(Array.from({ length: 31 }, (_, i) => ({ bookId: `x${i}`, quantity: 1 }))), /at most 30/);
  assert.match(P('nope'), /list/);
});
