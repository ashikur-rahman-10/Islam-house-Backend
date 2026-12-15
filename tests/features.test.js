import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, resolveFlags, isEnabled, planFeatureChange } from '../config/features.js';

const REG = {
  base: { label: 'Base', default: true, requires: [] },
  addon: { label: 'Addon', default: false, requires: ['base'] },
  extra: { label: 'Extra', default: false, requires: ['addon'] },
};

test('missing flags use defaults, unknown stored keys are dropped', () => {
  assert.deepEqual(resolveFlags({ nope: true, addon: true }, REG), { base: true, addon: true, extra: false });
  assert.equal(resolveFlags({}, FEATURES).reportExports, true);
});

test('a feature is only enabled when its requirements are enabled', () => {
  assert.equal(isEnabled({ addon: true, base: false }, 'addon', REG), false);
  assert.equal(isEnabled({ addon: true }, 'addon', REG), true);
  assert.equal(isEnabled({}, 'doesNotExist', REG), false);
});

test('cannot enable a feature while its requirement is off', () => {
  const r = planFeatureChange({ current: { base: false }, changes: { addon: true }, registry: REG });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /Turn on Base before Addon/);
});

test('cannot disable a feature another enabled feature needs', () => {
  const r = planFeatureChange({ current: { base: true, addon: true }, changes: { base: false }, registry: REG });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /needed by Addon/);
});

test('turning a requirement and its dependent off together is allowed', () => {
  const r = planFeatureChange({ current: { base: true, addon: true }, changes: { base: false, addon: false }, registry: REG });
  assert.equal(r.ok, true);
  assert.deepEqual(r.next, { base: false, addon: false, extra: false });
});

test('disabling a feature with live records asks for confirmation', () => {
  const r = planFeatureChange({ current: { base: true }, changes: { base: false }, usage: { base: 4 }, registry: REG });
  assert.equal(r.ok, true);
  assert.deepEqual(r.needsConfirm, [{ key: 'base', label: 'Base', records: 4 }]);
});

test('unknown keys and non-boolean values are rejected', () => {
  assert.equal(planFeatureChange({ current: {}, changes: { ghost: true }, registry: REG }).ok, false);
  assert.equal(planFeatureChange({ current: {}, changes: { base: 'yes' }, registry: REG }).ok, false);
});

test('registry has no toggle for authentication, authorization, audit or finance', () => {
  for (const k of Object.keys(FEATURES)) assert.doesNotMatch(k, /auth|audit|permission|invoice|payment|ledger/i);
});
