import test from 'node:test';
import assert from 'node:assert/strict';
import { bannerProblems, isLive, sortBanners, isSafeLink } from '../config/bannerRules.js';

const now = new Date('2026-11-01T12:00:00Z');
const ok = { title: 'Winter sale', status: 'active' };

test('text-only banner is valid with a heading; empty banner is not', () => {
  assert.deepEqual(bannerProblems(ok), []);
  assert.match(bannerProblems({ status: 'active' })[0], /needs a heading/);
  assert.deepEqual(bannerProblems({ desktopImageUrl: 'https://i.ibb.co/x.jpg' }), []);
});

test('links: site paths and https only', () => {
  for (const good of ['', '/books', '/books?x=1', 'https://example.com/a']) assert.equal(isSafeLink(good), true, good);
  for (const bad of ['javascript:alert(1)', '//evil.com', 'http://example.com', 'data:text/html,x', 'books']) assert.equal(isSafeLink(bad), false, bad);
  assert.ok(bannerProblems({ ...ok, ctaText: 'Go', ctaLink: 'javascript:alert(1)' }).length > 0);
  assert.ok(bannerProblems({ ...ok, ctaText: 'Go' }).some((p) => /needs a link/.test(p)));
});

test('image URLs must be https; custom theme needs both colours', () => {
  assert.ok(bannerProblems({ ...ok, desktopImageUrl: 'http://x/y.jpg' }).length > 0);
  assert.ok(bannerProblems({ ...ok, mobileImageUrl: 'javascript:1' }).length > 0);
  assert.ok(bannerProblems({ ...ok, theme: 'custom', bgColor: '#fff' }).length > 0);
  assert.deepEqual(bannerProblems({ ...ok, theme: 'custom', bgColor: '#0b8043', textColor: '#ffffff' }), []);
});

test('schedule: start must be before end', () => {
  assert.ok(bannerProblems({ ...ok, startsAt: '2026-12-01', endsAt: '2026-11-01' }).length > 0);
});

test('live only when active and inside the schedule window', () => {
  assert.equal(isLive(ok, now), true);
  assert.equal(isLive({ ...ok, status: 'inactive' }, now), false);
  assert.equal(isLive({ ...ok, startsAt: new Date('2026-11-02') }, now), false);
  assert.equal(isLive({ ...ok, endsAt: new Date('2026-10-31') }, now), false);
  assert.equal(isLive({ ...ok, startsAt: new Date('2026-10-01'), endsAt: new Date('2026-12-01') }, now), true);
});

test('display order is respected, ties are stable', () => {
  const list = [{ _id: 'b', order: 2 }, { _id: 'a', order: 1 }, { _id: 'c', order: 1 }];
  assert.deepEqual(sortBanners(list).map((b) => b._id), ['a', 'c', 'b']);
});
