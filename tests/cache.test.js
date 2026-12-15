import test from 'node:test';
import assert from 'node:assert/strict';
import { noStore, publicCache, revalidate } from '../middleware/cache.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { AppError } from '../utils/AppError.js';

const fakeRes = () => { const h = {}; return { h, set(k, v) { h[k] = v; return this; }, status() { return this; }, json() { return this; } }; };
const run = (mw, method = 'GET') => { const res = fakeRes(); let called = false; mw({ method }, res, () => { called = true; }); return { res, called }; };

test('noStore forbids any caching', () => {
  const { res, called } = run(noStore);
  assert.equal(res.h['Cache-Control'], 'no-store'); assert.ok(called);
});

test('publicCache lets browser and CDN keep GET responses briefly, never other methods', () => {
  assert.equal(run(publicCache(30)).res.h['Cache-Control'], 'public, max-age=30, s-maxage=60, stale-while-revalidate=300');
  assert.equal(run(publicCache(300)).res.h['Cache-Control'], 'public, max-age=300, s-maxage=600, stale-while-revalidate=300');
  assert.equal(run(publicCache(30), 'POST').res.h['Cache-Control'], undefined);
});

test('revalidate keeps a copy but always asks the server first', () => {
  assert.equal(run(revalidate).res.h['Cache-Control'], 'no-cache');
});

test('errors are never cached, even on a cacheable route', () => {
  const res = fakeRes();
  res.set('Cache-Control', 'public, max-age=30'); // what publicCache set before the handler failed
  errorHandler(new AppError(404, 'Not found'), {}, res, () => {});
  assert.equal(res.h['Cache-Control'], 'no-store');
});
