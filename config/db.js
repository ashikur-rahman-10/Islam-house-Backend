import fs from 'node:fs';
import { MongoClient } from 'mongodb';

export const COLLECTION_NAMES = [
  'users', 'customers', 'books', 'authors', 'publishers', 'categories',
  'warehouses', 'inventory', 'stockMovements', 'suppliers', 'purchases',
  'orders', 'sales', 'payments', 'invoiceCounters', 'invoiceAccessTokens',
  'expenses', 'financialTransactions', 'accounts', 'returns', 'settings', 'auditLogs',
  'translators', 'supplierPayments', 'supplierBills', 'supportRequests', 'inventoryBatches', 'damagedStock', 'roleTemplates', 'quotations', 'banners', 'editors', 'employeeSessions', 'loginAttempts', 'productionJobs', 'historicalSales', 'migrationImports',
];

let client;
let db;
let cols;

let connecting;

// One shared connection, reused by every request (important on Vercel: new connections on each request would exhaust Atlas).
// The promise is cached so simultaneous first requests share a single connect.
export function connectDB() {
  if (db) return Promise.resolve(db);
  if (connecting) return connecting;
  connecting = (async () => {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      throw new Error(`MONGODB_URI is not set. The backend reads a file named ".env" in ${process.cwd()} - ${fs.existsSync('.env') ? 'it exists, so check the MONGODB_URI line (and that the file is saved as UTF-8)' : 'there is no such file; copy .env.example to .env and fill it in'}. On Vercel, add it under Project Settings -> Environment Variables. Run "npm run check:env" for help.`);
    }
    const c = new MongoClient(uri, { maxPoolSize: 10, serverSelectionTimeoutMS: 8000, appName: 'islam-house-api' });
    await c.connect();
    client = c;
    db = c.db(process.env.DB_NAME || 'islam_house_publications');
    cols = Object.fromEntries(COLLECTION_NAMES.map((n) => [n, db.collection(n)]));
    return db;
  })();
  connecting.catch(() => { connecting = undefined; }); // a failed connect is retried on the next request
  return connecting;
}

export const getDb = () => {
  if (!db) throw new Error('Database not connected');
  return db;
};
export const getClient = () => client;
export const getCollections = () => {
  if (!cols) throw new Error('Database not connected');
  return cols;
};

export async function closeDB() {
  if (client) await client.close();
  client = db = cols = connecting = undefined;
}

// Runs fn(session) inside a MongoDB transaction (needs a replica set, e.g. Atlas).
// fn may run more than once on transient errors, so keep it free of outside side effects.
export async function runInTransaction(fn) {
  const session = client.startSession();
  try {
    let result;
    await session.withTransaction(
      async () => { result = await fn(session); },
      { readConcern: { level: 'majority' }, writeConcern: { w: 'majority' }, readPreference: 'primary' },
    );
    return result;
  } finally {
    await session.endSession();
  }
}
