import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import { connectDB, closeDB, getCollections } from '../config/db.js';

const str = (field) => ({ [field]: { $type: 'string' } });

// [collection, keys, options]  -- partial indexes let optional fields (isbn, orderId...) be missing
const INDEXES = [
  ['users', { firebaseUid: 1 }, { unique: true, partialFilterExpression: str('firebaseUid'), name: 'uniq_firebaseUid' }],
  ['users', { email: 1 }, { unique: true, partialFilterExpression: str('email'), name: 'uniq_email' }],
  ['users', { role: 1 }, { name: 'role' }],
  ['users', { username: 1 }, { unique: true, partialFilterExpression: str('username'), name: 'uniq_username' }],
  ['users', { status: 1, role: 1 }, { name: 'status_role' }],
  ['employeeSessions', { expiresAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_expiresAt' }],
  ['employeeSessions', { userId: 1 }, { name: 'userId' }],
  ['loginAttempts', { resetAt: 1 }, { expireAfterSeconds: 0, name: 'ttl_resetAt' }],
  ['auditLogs', { actorId: 1, createdAt: -1 }, { name: 'actor_createdAt' }],
  ['customers', { userId: 1 }, { unique: true, partialFilterExpression: { userId: { $type: 'objectId' } }, name: 'uniq_userId' }],
  // NOT unique on purpose: several customers can share one mobile number
  ['customers', { phone: 1 }, { name: 'phone' }],
  ['customers', { phoneNormalized: 1 }, { name: 'phoneNormalized' }],
  ['customers', { offlineKey: 1 }, { sparse: true, name: 'offlineKey' }],
  ['inventoryBatches', { batchNumber: 1 }, { unique: true, name: 'uniq_batchNumber' }],
  ['inventoryBatches', { bookId: 1, status: 1, receivedAt: 1 }, { name: 'fifo' }],
  // receiving the same purchase line twice cannot create a second batch
  ['inventoryBatches', { purchaseId: 1, bookId: 1 }, { unique: true, partialFilterExpression: { purchaseId: { $type: 'objectId' } }, name: 'uniq_purchase_book' }],
  ['damagedStock', { returnId: 1 }, { name: 'returnId' }],

  ['books', { sku: 1 }, { unique: true, name: 'uniq_sku' }],
  ['books', { isbn: 1 }, { unique: true, partialFilterExpression: str('isbn'), name: 'uniq_isbn' }], // store isbn only when non-empty
  ['books', { slug: 1 }, { unique: true, name: 'uniq_slug' }],
  ['warehouses', { name: 1 }, { unique: true, name: 'uniq_name' }],

  ['inventory', { bookId: 1, warehouseId: 1 }, { unique: true, name: 'uniq_book_warehouse' }],
  ['stockMovements', { bookId: 1, createdAt: -1 }, { name: 'book_createdAt' }],
  ['stockMovements', { referenceType: 1, referenceId: 1 }, { name: 'reference' }],

  ['purchases', { purchaseNumber: 1 }, { unique: true, name: 'uniq_purchaseNumber' }],
  ['orders', { orderNumber: 1 }, { unique: true, name: 'uniq_orderNumber' }],
  ['orders', { customerId: 1, createdAt: -1 }, { name: 'customer_createdAt' }],

  ['sales', { invoiceNumber: 1 }, { unique: true, name: 'uniq_invoiceNumber' }],
  ['sales', { salesExecutiveId: 1, finalizedAt: -1 }, { name: 'executive_finalizedAt' }],
  ['sales', { orderId: 1 }, { unique: true, partialFilterExpression: { orderId: { $type: 'objectId' } }, name: 'uniq_orderId' }],

  ['payments', { paymentNumber: 1 }, { unique: true, name: 'uniq_paymentNumber' }],
  ['payments', { invoiceId: 1, receivedAt: -1 }, { name: 'invoice_receivedAt' }],
  ['returns', { returnNumber: 1 }, { unique: true, name: 'uniq_returnNumber' }],

  ['expenses', { expenseNumber: 1 }, { unique: true, name: 'uniq_expenseNumber' }],
  ['expenses', { expenseDate: -1, category: 1 }, { name: 'date_category' }],
  // idempotency: one money movement per source record
  ['financialTransactions', { referenceType: 1, referenceId: 1, transactionType: 1 }, { unique: true, name: 'uniq_reference_txn' }],

  ['auditLogs', { actorId: 1, createdAt: -1 }, { name: 'actor_createdAt' }],
  ['auditLogs', { entityType: 1, entityId: 1 }, { name: 'entity' }],
  ['invoiceAccessTokens', { tokenHash: 1 }, { unique: true, name: 'uniq_tokenHash' }],

  // idempotency keys: one record per (user, requestId)
  ...['sales', 'payments', 'orders', 'purchases', 'returns', 'expenses'].map((c) => [c, { idempotencyKey: 1 }, { unique: true, partialFilterExpression: str('idempotencyKey'), name: 'uniq_idempotencyKey' }]),
  ['supplierBills', { supplierId: 1, billKey: 1 }, { unique: true, name: 'uniq_supplier_billKey' }],
  ['supplierBills', { supplierId: 1, billDate: -1 }, { name: 'supplier_billDate' }],
  ['supplierPayments', { supplierId: 1, billId: 1 }, { name: 'supplier_bill' }],
  ['supplierPayments', { supplierId: 1, paidAt: -1 }, { name: 'supplier_paidAt' }],
  ['supplierPayments', { paidAt: -1 }, { name: 'paidAt' }],
  ['supplierPayments', { idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } }, name: 'uniq_supplierPayment_idem' }],
  ['supplierPayments', { paymentNumber: 1 }, { unique: true, name: 'uniq_paymentNumber' }],
  ['payments', { orderId: 1 }, { name: 'orderId' }],
  ['sales', { customerId: 1, finalizedAt: -1 }, { name: 'customer_finalizedAt' }],
  ['sales', { dueAmount: 1 }, { partialFilterExpression: { dueAmount: { $gt: 0 } }, name: 'due_open' }],
  ['returns', { invoiceId: 1 }, { name: 'invoiceId' }],
  ['accounts', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['quotations', { number: 1 }, { unique: true, name: 'uniq_number' }],
  ['quotations', { idempotencyKey: 1 }, { unique: true, partialFilterExpression: str('idempotencyKey'), name: 'uniq_idempotencyKey' }],
  ['quotations', { createdBy: 1, createdAt: -1 }, { name: 'creator_createdAt' }],
  ['quotations', { status: 1, validUntil: 1 }, { name: 'status_validUntil' }],
  ['banners', { status: 1, order: 1 }, { name: 'status_order' }],
  ['authors', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['translators', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['editors', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['publishers', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['categories', { name: 1 }, { unique: true, name: 'uniq_name' }],
  ['suppliers', { name: 1 }, { name: 'name' }],
  ['productionJobs', { jobNumber: 1 }, { unique: true, name: 'uniq_jobNumber' }],
  ['productionJobs', { status: 1, createdAt: -1 }, { name: 'status_createdAt' }],
  ['historicalSales', { month: 1 }, { unique: true, name: 'uniq_month' }],
  ['migrationImports', { type: 1, hash: 1 }, { unique: true, name: 'uniq_type_hash' }],
  ['invoiceAccessTokens', { invoiceId: 1 }, { name: 'invoiceId' }],
];

export async function createAllIndexes({ log = false } = {}) {
  const cols = getCollections();
  // An old text index on "title" makes MongoDB read each book's own "language" field ("bn") as a text-search language
  // override, which rejects every insert ("language override unsupported: bn"). Book search uses a regex, so the index is
  // not needed and is removed if an earlier run created it.
  try {
    await cols.books.dropIndex('title_text');
    if (log) console.log('Removed old books.title_text index');
  } catch (e) {
    if (![26, 27].includes(e.code)) throw e; // 26 = no collection yet, 27 = index not found: both fine
  }
  for (const [name, keys, options] of INDEXES) {
    await cols[name].createIndex(keys, options);
    if (log) console.log(`✔ ${name}.${options.name}`);
  }
}

async function main() {
  await connectDB();
  await createAllIndexes({ log: true });
  await closeDB();
  console.log('Indexes ready.');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
