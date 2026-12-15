import test from 'node:test';
import assert from 'node:assert/strict';
import { pickPaymentAccount, publicAccount, activeAccounts } from '../services/paymentAccounts.js';

const settings = { paymentAccounts: [
  { id: 'acc-bkash-1', method: 'bkash', label: 'bKash Personal', accountNumber: '01711111111', qrUrl: 'https://i.ibb.co/q.png', active: true, secretNote: 'x' },
  { id: 'acc-bank-1', method: 'bank', label: 'City Bank', accountNumber: '1234567', bankName: 'City Bank', active: true },
  { id: 'acc-old-1', method: 'nagad', label: 'Old Nagad', accountNumber: '01899999999', active: false },
] };

test('only active accounts are shown to customers, and only public fields', () => {
  assert.equal(activeAccounts(settings).length, 2);
  assert.equal('secretNote' in publicAccount(settings.paymentAccounts[0]), false);
  assert.equal(publicAccount(settings.paymentAccounts[0]).qrUrl, 'https://i.ibb.co/q.png');
});

test('chosen account becomes a snapshot on the order', () => {
  const s = pickPaymentAccount(settings, 'bkash', 'acc-bkash-1');
  assert.deepEqual(s, { id: 'acc-bkash-1', method: 'bkash', label: 'bKash Personal', accountNumber: '01711111111', accountName: '', bankName: '' });
  assert.equal(pickPaymentAccount(settings, 'bkash', undefined), null);
});

test('inactive, unknown or wrong-method accounts are refused', () => {
  assert.throws(() => pickPaymentAccount(settings, 'nagad', 'acc-old-1'), /not available/);
  assert.throws(() => pickPaymentAccount(settings, 'bkash', 'nope'), /not available/);
  assert.throws(() => pickPaymentAccount(settings, 'nagad', 'acc-bkash-1'), /not available/);
});
