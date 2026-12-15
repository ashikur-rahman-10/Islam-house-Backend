import 'dotenv/config';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { firebaseAuth, initFirebaseAdmin } from '../config/firebaseAdmin.js';
import { defaultSettings } from '../config/defaultSettings.js';
import { normalizeEmail } from '../services/userService.js';

async function main() {
  const email = normalizeEmail(process.env.SUPER_ADMIN_EMAIL);
  if (!email) throw new Error('Set SUPER_ADMIN_EMAIL in .env');

  initFirebaseAdmin();
  await connectDB();
  const { users, warehouses, settings } = getCollections();
  const now = new Date();

  // default warehouse (single-warehouse v1, but keeps warehouseId for later)
  const warehouseName = process.env.DEFAULT_WAREHOUSE_NAME || 'Main Warehouse';
  await warehouses.updateOne(
    { name: warehouseName },
    { $setOnInsert: { name: warehouseName, status: 'active', createdAt: now } },
    { upsert: true },
  );

  // default money accounts (cash, bank, bKash, Rocket, Nagad)
  const { accounts } = getCollections();
  const defaults = [
    { name: 'Main Cash', type: 'cash', provider: null },
    { name: 'Main Bank', type: 'bank', provider: null },
    { name: 'bKash', type: 'mobile_financial_service', provider: 'bkash' },
    { name: 'Rocket', type: 'mobile_financial_service', provider: 'rocket' },
    { name: 'Nagad', type: 'mobile_financial_service', provider: 'nagad' },
  ];
  for (const a of defaults) {
    await accounts.updateOne({ name: a.name }, { $setOnInsert: { ...a, openingBalance: 0, status: 'active', createdAt: now } }, { upsert: true });
  }

  // default settings
  await settings.updateOne(
    { _id: 'app-settings' },
    { $setOnInsert: { ...defaultSettings, updatedAt: now } },
    { upsert: true },
  );

  // link to Firebase uid if that Google account already exists, otherwise link on first login
  let firebaseUid = null;
  try {
    firebaseUid = (await firebaseAuth().getUserByEmail(email)).uid;
  } catch {
    console.log('No Firebase user yet for that email - it will link on first Google login.');
  }

  await users.updateOne(
    { email },
    {
      $set: { role: 'super_admin', status: 'active', updatedAt: now,
              ...(firebaseUid && { firebaseUid }) },
      $setOnInsert: {
        name: process.env.SUPER_ADMIN_NAME || 'Super Admin',
        email, phone: '', permissions: [], createdAt: now,
        ...(!firebaseUid && { firebaseUid: null }),
      },
    },
    { upsert: true },
  );

  console.log(`Super Admin ready: ${email}`);
  await closeDB();
}

main().catch((e) => { console.error(e); process.exit(1); });
