import { AppError } from '../utils/AppError.js';

// Online payment accounts the shop shows to customers (bKash, Nagad, Rocket, bank accounts, QR codes).
export const ACCOUNT_METHODS = ['bkash', 'nagad', 'rocket', 'bank'];

// only what a customer needs to see (never anything internal)
export const publicAccount = (a) => ({
  id: a.id, method: a.method, label: a.label, accountNumber: a.accountNumber, accountName: a.accountName || '',
  accountType: a.accountType || '', bankName: a.bankName || '', branch: a.branch || '', instructions: a.instructions || '', qrUrl: a.qrUrl || '',
});

export const activeAccounts = (settings) => (settings.paymentAccounts || []).filter((a) => a.active !== false);

/**
 * Which account did the customer pay to? Returns the snapshot stored on the order (so later edits to the
 * account never change what an old order says), or null when none was chosen.
 * A chosen account must be active and must match the payment method.
 */
export function pickPaymentAccount(settings, method, id) {
  if (!id) return null;
  const a = activeAccounts(settings).find((x) => x.id === id);
  if (!a || a.method !== method) throw new AppError(400, 'This payment account is not available. Please choose another.');
  return { id: a.id, method: a.method, label: a.label, accountNumber: a.accountNumber, accountName: a.accountName || '', bankName: a.bankName || '' };
}
