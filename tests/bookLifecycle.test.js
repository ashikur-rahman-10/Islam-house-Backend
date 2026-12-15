import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycleChange } from '../config/bookLifecycle.js';

// apply a change to a plain object, the way MongoDB would
const apply = (book, status) => {
  const c = lifecycleChange(book, status);
  if (!c) return book;
  const out = { ...book, ...c.set };
  for (const k of Object.keys(c.unset)) delete out[k];
  return out;
};

test('live item: deactivate hides it, activate shows it again (the reported bug)', () => {
  let b = { status: 'active', isPublished: true };
  b = apply(b, 'inactive');
  assert.equal(b.status, 'inactive'); assert.equal(b.isPublished, false);
  b = apply(b, 'active');
  assert.equal(b.status, 'active'); assert.equal(b.isPublished, true);
  assert.equal('publishedBeforeInactive' in b, false); // memory is cleaned up
});

test('archive then restore also comes back live', () => {
  let b = apply({ status: 'active', isPublished: true }, 'archived');
  assert.equal(b.isPublished, false);
  b = apply(b, 'active');
  assert.equal(b.isPublished, true);
});

test('inactive -> archived -> active keeps the original visibility', () => {
  let b = apply({ status: 'active', isPublished: true }, 'inactive');
  b = apply(b, 'archived');
  b = apply(b, 'active');
  assert.equal(b.isPublished, true);
});

test('an item that was a hidden draft stays a hidden draft after deactivate/activate', () => {
  let b = apply({ status: 'active', isPublished: false }, 'inactive');
  b = apply(b, 'active');
  assert.equal(b.isPublished, false);
});

test('old records deactivated before the fix (no memory) come back live', () => {
  const old = { status: 'inactive', isPublished: false };
  assert.equal(apply(old, 'active').isPublished, true);
});

test('records without a status count as active; same status is a no-op', () => {
  assert.equal(lifecycleChange({ isPublished: true }, 'active'), null);
  assert.equal(apply({ isPublished: true }, 'inactive').status, 'inactive');
});
