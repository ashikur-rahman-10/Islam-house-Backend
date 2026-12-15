import test from 'node:test';
import assert from 'node:assert/strict';
import { effectiveStatus, nextStatus, mayApprove, isEditable } from '../config/quotationFlow.js';
import { priceFor } from '../services/pricing.js';
import { resolveDiscounts } from '../services/discountPolicy.js';
import { P, ROLES, hasPermission } from '../config/permissions.js';
import { FEATURES, isEnabled } from '../config/features.js';

const day = 86400000;
const now = new Date('2026-11-01T00:00:00Z');
const q = (status, extra = {}) => ({ status, createdBy: 'u1', validUntil: new Date(now.getTime() + day), ...extra });

test('normal path: draft -> pending -> approved -> accepted -> converted', () => {
  let s = 'draft';
  for (const [action, to] of [['submit', 'pending_approval'], ['approve', 'approved'], ['accept', 'accepted'], ['convert', 'converted']]) {
    const r = nextStatus(q(s), action, now);
    assert.equal(r.ok, true, action); assert.equal(r.to, to); s = r.to;
  }
});

test('cannot skip steps: draft cannot be approved, approved cannot be converted', () => {
  assert.equal(nextStatus(q('draft'), 'approve', now).ok, false);
  assert.equal(nextStatus(q('approved'), 'convert', now).ok, false);
  assert.equal(nextStatus(q('pending_approval'), 'accept', now).ok, false);
});

test('a converted quotation can never be converted again', () => {
  assert.equal(nextStatus(q('converted'), 'convert', now).ok, false);
  assert.equal(nextStatus(q('converted'), 'cancel', now).ok, false);
});

test('expiry: approved/accepted past valid-until are expired and cannot be accepted or converted', () => {
  const old = { validUntil: new Date(now.getTime() - 1000) };
  assert.equal(effectiveStatus(q('approved', old), now), 'expired');
  assert.equal(nextStatus(q('accepted', old), 'convert', now).expired, true);
  assert.equal(nextStatus(q('approved', old), 'accept', now).ok, false);
  assert.equal(effectiveStatus(q('draft', old), now), 'draft'); // drafts can be edited to extend
  assert.equal(effectiveStatus(q('converted', old), now), 'converted'); // history is never rewritten
});

test('rejection by approver or customer; cancel allowed before acceptance only', () => {
  assert.equal(nextStatus(q('pending_approval'), 'decline', now).to, 'rejected');
  assert.equal(nextStatus(q('approved'), 'reject', now).to, 'rejected');
  assert.equal(nextStatus(q('approved'), 'cancel', now).ok, true);
  assert.equal(nextStatus(q('accepted'), 'cancel', now).ok, false);
});

test('only drafts are editable (frozen price snapshot afterwards)', () => {
  assert.equal(isEditable(q('draft')), true);
  for (const s of ['pending_approval', 'approved', 'accepted', 'converted']) assert.equal(isEditable(q(s)), false);
});

test('four-eyes approval: not your own, unless Super Admin', () => {
  assert.equal(mayApprove({ _id: 'u1', role: ROLES.ADMIN }, q('pending_approval'), true), false);
  assert.equal(mayApprove({ _id: 'u2', role: ROLES.ADMIN }, q('pending_approval'), true), true);
  assert.equal(mayApprove({ _id: 'u1', role: ROLES.SUPER_ADMIN }, q('pending_approval'), true), true);
  assert.equal(mayApprove({ _id: 'u2', role: ROLES.ADMIN }, q('pending_approval'), false), false);
});

test('wholesale price list needs a wholesale price and never falls back to retail', () => {
  const eff = (b) => b.sellingPrice;
  assert.equal(priceFor({ title: 'A', sellingPrice: 100, wholesalePrice: 70 }, 'wholesale', eff), 70);
  assert.equal(priceFor({ title: 'A', sellingPrice: 100, wholesalePrice: 70 }, 'retail', eff), 100);
  assert.throws(() => priceFor({ title: 'A', sellingPrice: 100, wholesalePrice: null }, 'wholesale', eff), /No wholesale price/);
});

test('quotation discounts follow the same limit as POS', () => {
  const lines = [{ unitPrice: 100, quantity: 1, discountPercent: 30 }];
  assert.equal(resolveDiscounts({ lines, canApply: true, canApprove: false, maxPercent: 10 }).ok, false);
  assert.equal(resolveDiscounts({ lines, canApply: true, canApprove: true, maxPercent: 10 }).ok, true);
});

test('role defaults for the new permissions', () => {
  const se = { role: ROLES.SALES_EXECUTIVE };
  assert.ok(hasPermission(se, P.QUOTATIONS_CREATE) && hasPermission(se, P.QUOTATIONS_CONVERT));
  assert.ok(!hasPermission(se, P.QUOTATIONS_APPROVE) && !hasPermission(se, P.PRICING_OVERRIDE) && !hasPermission(se, P.BANNERS_MANAGE));
  assert.ok(hasPermission({ role: ROLES.ADMIN }, P.QUOTATIONS_APPROVE));
  assert.ok(!hasPermission({ role: ROLES.WAREHOUSE_MANAGER }, P.QUOTATIONS_CREATE));
});

test('new modules ship switched off until the owner enables them', () => {
  for (const k of ['quotations', 'wholesale', 'banners']) {
    assert.equal(FEATURES[k].default, false);
    assert.equal(isEnabled({}, k), false);
    assert.equal(isEnabled({ [k]: true }, k), true);
  }
});

import { canReserve, RELEASE_ON } from '../config/quotationFlow.js';
import { planFeatureChange } from '../config/features.js';

test('stock can be reserved only for approved or accepted quotations, once', () => {
  assert.equal(canReserve(q('approved'), now).ok, true);
  assert.equal(canReserve(q('accepted'), now).ok, true);
  assert.equal(canReserve(q('draft'), now).ok, false);
  assert.equal(canReserve(q('pending_approval'), now).ok, false);
  assert.equal(canReserve(q('converted'), now).ok, false);
  assert.match(canReserve(q('approved', { reservation: { allocations: [] } }), now).error, /already reserved/);
  assert.match(canReserve(q('approved', { validUntil: new Date(now.getTime() - 1000) }), now).error, /expired/);
});

test('reservation is given back when a quotation is rejected, cancelled or expires', () => {
  assert.deepEqual([...RELEASE_ON].sort(), ['cancelled', 'expired', 'rejected']);
  assert.ok(!RELEASE_ON.includes('converted')); // conversion consumes it instead
});

test('reservation switch needs quotations on, is off by default, and asks for confirmation when stock is held', () => {
  assert.equal(FEATURES.quotationReservation.default, false);
  assert.equal(planFeatureChange({ current: {}, changes: { quotationReservation: true } }).ok, false);
  assert.equal(planFeatureChange({ current: { quotations: true }, changes: { quotationReservation: true } }).ok, true);
  const off = planFeatureChange({ current: { quotations: true, quotationReservation: true }, changes: { quotationReservation: false }, usage: { quotationReservation: 3 } });
  assert.equal(off.ok, true); assert.equal(off.needsConfirm[0].records, 3);
  // cannot turn quotations off while reservations depend on it
  assert.equal(planFeatureChange({ current: { quotations: true, quotationReservation: true }, changes: { quotations: false } }).ok, false);
});

test('only admins hold the reserve permission by default', () => {
  assert.ok(hasPermission({ role: ROLES.ADMIN }, P.QUOTATIONS_RESERVE));
  assert.ok(!hasPermission({ role: ROLES.SALES_EXECUTIVE }, P.QUOTATIONS_RESERVE));
});
