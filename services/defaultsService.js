// Records the system cannot work without: one warehouse and one money account per payment method.
// "Clear all data" or restoring a backup can remove them, so they are put back automatically.
// auto: true marks what was made here, so a restore can replace it with the one from the backup file.
import { getCollections } from '../config/db.js';

const DEFAULT_ACCOUNTS = [
  { name: 'Main Cash', type: 'cash', provider: null },
  { name: 'Main Bank', type: 'bank', provider: null },
  { name: 'bKash', type: 'mobile_financial_service', provider: 'bkash' },
  { name: 'Rocket', type: 'mobile_financial_service', provider: 'rocket' },
  { name: 'Nagad', type: 'mobile_financial_service', provider: 'nagad' },
];

export async function ensureWarehouse() {
  const { warehouses } = getCollections();
  const oldest = () => warehouses.findOne({ status: 'active' }, { sort: { createdAt: 1 } });
  const found = await oldest();
  if (found) return found;
  const name = process.env.DEFAULT_WAREHOUSE_NAME || 'Main Warehouse';
  try {
    await warehouses.updateOne({ name }, { $set: { status: 'active' }, $setOnInsert: { createdAt: new Date(), auto: true } }, { upsert: true });
  } catch (e) {
    if (e.code !== 11000) throw e; // another request made it at the same moment
  }
  return oldest();
}

/** Adds an account only for a method that has none at all: one switched off on purpose stays off. */
export async function ensureAccounts({ session } = {}) {
  const { accounts } = getCollections();
  for (const a of DEFAULT_ACCOUNTS) {
    const match = { type: a.type, ...(a.provider && { provider: a.provider }) };
    if (await accounts.findOne(match, { session, projection: { _id: 1 } })) continue;
    await accounts.updateOne({ name: a.name }, { $setOnInsert: { ...a, openingBalance: 0, status: 'active', createdAt: new Date(), auto: true } }, { upsert: true, session });
  }
}

export async function ensureDefaults() {
  await ensureWarehouse();
  await ensureAccounts();
}
