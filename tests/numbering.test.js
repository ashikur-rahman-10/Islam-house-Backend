import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { nextNumber } from '../services/counterService.js';

// a tiny in-memory stand-in for the counters collection
const fakeCounters = (docs = []) => {
  const m = new Map(docs.map((d) => [d._id, { ...d }]));
  return {
    findOne: async ({ _id }) => m.get(_id) || null,
    find: ({ _id }) => ({ toArray: async () => [...m.values()].filter((d) => _id.test(d._id)) }),
    updateOne: async ({ _id }, u) => { if (!m.has(_id)) m.set(_id, { _id, ...u.$setOnInsert }); },
    findOneAndUpdate: async ({ _id }, u) => { const d = m.get(_id); d.lastNumber += u.$inc.lastNumber; return d; },
  };
};

test('numbers look like INV-26-001 and count up', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T06:00:00Z') });
  const counters = fakeCounters();
  assert.equal((await nextNumber('invoice', 'INV', { counters })).number, 'INV-26-001');
  assert.equal((await nextNumber('invoice', 'INV', { counters })).number, 'INV-26-002');
  assert.equal((await nextNumber('payment', 'PAY', { counters })).number, 'PAY-26-001');
  mock.timers.reset();
});

test('a new year keeps counting from where the old year ended (27 continues after 26)', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-02T06:00:00Z') });
  const counters = fakeCounters([{ _id: 'run-payment', lastNumber: 150, prefix: 'PAY' }]);
  assert.equal((await nextNumber('payment', 'PAY', { counters })).number, 'PAY-27-151');
  mock.timers.reset();
});

test('first use after the upgrade carries on after the old yearly counter', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-17T06:00:00Z') });
  const counters = fakeCounters([{ _id: 'invoice-2026', lastNumber: 57 }, { _id: 'supplier-invoice-2026', lastNumber: 900 }]);
  assert.equal((await nextNumber('invoice', 'INV', { counters })).number, 'INV-26-058');
  mock.timers.reset();
});
