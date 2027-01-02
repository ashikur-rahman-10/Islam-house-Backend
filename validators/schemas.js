import { z } from 'zod';
import { ObjectId } from 'mongodb';
import { normalizePhone } from '../utils/phone.js';

export const oid = z.string().regex(/^[a-fA-F0-9]{24}$/, 'Invalid id').transform((s) => new ObjectId(s));
const money = z.number().finite().min(0).max(100000000);
const positive = z.number().finite().positive().max(100000000);
const qty = z.number().int().min(1).max(100000);
const requestId = z.string().trim().min(8).max(100).optional();
const phone = z.string().trim().regex(/^01\d{9}$/, 'Phone must look like 01XXXXXXXXX');
// customer mobile: any common format is accepted and kept as typed; searching uses a normalized copy
const mobile = z.string().trim().min(5).max(20).refine((v) => /^01\d{9}$/.test(normalizePhone(v)), 'Enter a valid mobile number (01XXXXXXXXX)');
const methods = z.enum(['cash', 'bank', 'bkash', 'rocket', 'nagad']);
const url = z.string().trim().url().max(500);
const text = (max = 500) => z.string().trim().max(max);

const bookFields = {
  title: z.string().trim().min(1).max(250),
  titleAlt: text(250).optional(),   // the title in the other language (English <-> Bangla)
  keywords: text(500).optional(),   // extra spellings, comma separated
  sku: z.string().trim().min(3).max(40).optional(),
  isbn: z.string().trim().max(20).optional().or(z.literal('')),
  authorIds: z.array(oid).max(20).optional(),
  translatorIds: z.array(oid).max(20).optional(),
  editorIds: z.array(oid).max(20).optional(),
  publisherId: oid.nullable().optional(),
  wholesalePrice: money.nullable().optional(),
  categoryIds: z.array(oid).max(20).optional(),
  description: text(10000).optional(),
  language: z.string().trim().min(2).max(10).optional(),
  edition: text(60).optional(),
  pages: z.number().int().min(1).max(20000).nullable().optional(),
  binding: z.enum(['paperback', 'hardcover', 'other']).optional(),
  coverImages: z.array(url).max(10).optional(),
  purchaseCost: money.optional(),
  sellingPrice: positive,
  discountType: z.enum(['percent', 'amount']).nullable().optional(),
  discountValue: money.nullable().optional(),
  salePrice: positive.nullable().optional(),
  reorderLevel: z.number().int().min(0).max(100000).optional(),
  isPublished: z.boolean().optional(),
  isFeatured: z.boolean().optional(),
  isPackage: z.boolean().optional(),
  components: z.array(z.object({ bookId: oid, quantity: z.number().int().min(1).max(1000) }).strict()).max(30).optional(),
  attributes: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,29}$/), z.union([z.string().trim().max(300), z.number(), z.boolean()])).refine((o) => Object.keys(o).length <= 20, 'Too many custom fields').optional(),
};
export const createBookSchema = z.object({ body: z.object(bookFields).strict() });
export const updateBookSchema = z.object({
  body: z.object(bookFields).partial().strict().refine((b) => Object.keys(b).length > 0, 'Nothing to update'),
});

export const catalogSchema = z.object({
  body: z.object({ name: z.string().trim().min(1).max(150), nameAlt: text(150).optional(), bio: text(2000).optional(), imageUrl: url.optional() }).strict(),
});
export const catalogUpdateSchema = z.object({
  body: z.object({ name: z.string().trim().min(1).max(150), nameAlt: text(150), bio: text(2000), imageUrl: url, status: z.enum(['active', 'hidden']) }).partial().strict(),
});

export const supplierSchema = z.object({
  body: z.object({ name: z.string().trim().min(1).max(150), phone: text(30).optional(), address: text(300).optional(), openingBalance: z.number().finite().optional(), status: z.enum(['active', 'inactive']).optional() }).strict(),
});

export const purchaseSchema = z.object({
  body: z.object({
    supplierId: oid, requestId, note: text(500).optional(), additionalCost: money.optional(),
    receiveNow: z.boolean().optional(), // true = also add the stock now, in the same step
    items: z.array(z.object({ bookId: oid, quantity: qty, unitCost: positive, expiryDate: z.coerce.date().optional() }).strict()).min(1).max(200),
    payment: z.object({ amount: positive, method: methods, accountId: oid.optional(), reference: text(100).optional() }).strict().optional(),
  }).strict(),
});
export const supplierPaymentSchema = z.object({
  body: z.object({ supplierId: oid, purchaseId: oid.optional(), amount: positive, method: methods, accountId: oid.optional(), reference: text(100).optional() }).strict(),
});

export const supplierPaymentCreateSchema = z.object({
  body: z.object({
    requestId: z.string().trim().min(8).max(100),
    supplierId: oid,
    // WHAT this payment is for (exactly one): an existing vendor bill, the opening balance, a brand-new bill, or "general" (not tied to a bill)
    billId: oid.optional(),
    target: z.enum(['opening', 'general']).optional(),
    newBill: z.object({ billNumber: text(60).min(1), amount: money, billDate: z.coerce.date().optional() }).strict().optional(),
    billNumber: text(60).optional(), // the vendor's own memo / bill number (general payments only)
    billDate: z.coerce.date().optional(),
    amount: money.optional(), // money paid now
    discount: money.optional(), // part of the bill the vendor agreed to waive (negotiated), no money moves
    method: methods.optional(), accountId: oid.optional(), reference: text(100).optional(),
    note: text(500).optional(),
  }).strict().refine((b) => [b.billId, b.target, b.newBill].filter(Boolean).length <= 1, { message: 'Choose one thing to pay: a bill, the opening balance, a new bill or a general payment' }),
});

export const adjustmentSchema = z.object({
  body: z.object({
    bookId: oid, type: z.enum(['adjustment', 'damage', 'opening', 'gift']),
    quantityChange: z.number().int().optional(), newQuantity: z.number().int().min(0).optional(),
    unitCost: positive.optional(), expiryDate: z.coerce.date().optional(), batchId: oid.optional(),
    reason: z.string().trim().min(3).max(300),
  }).strict().refine((b) => (b.quantityChange === undefined) !== (b.newQuantity === undefined), 'Provide either quantityChange or newQuantity'),
});

export const orderSchema = z.object({
  body: z.object({
    requestId,
    items: z.array(z.object({ bookId: oid, quantity: z.number().int().min(1).max(100) }).strict()).min(1).max(50),
    paymentMethod: z.enum(['cod', 'bank', 'bkash', 'rocket', 'nagad']),
    paymentAccountId: z.string().trim().max(40).optional(),
    paymentReference: text(100).optional(), paymentAmount: positive.optional(),
    deliveryAddress: z.object({ name: z.string().trim().min(2).max(100), phone, address: z.string().trim().min(5).max(300), area: z.string().trim().min(2).max(60) }).strict(),
    note: text(300).optional(),
  }).strict(),
});
export const orderStatusSchema = z.object({
  body: z.object({
    status: z.enum(['confirmed', 'processing', 'shipped', 'delivered', 'cancelled']),
    collect: z.object({ method: methods.optional(), amount: positive.optional(), accountId: oid.optional(), transactionReference: text(100).optional() }).strict().optional(),
  }).strict(),
});
export const orderPaymentSchema = z.object({
  body: z.object({ method: z.enum(['bank', 'bkash', 'rocket', 'nagad']), amount: positive, transactionReference: z.string().trim().min(3).max(100) }).strict(),
});
export const cancelSchema = z.object({ body: z.object({ reason: text(300).optional() }).strict() });

const payLine = z.object({ method: methods, amount: positive, transactionReference: text(100).optional(), accountId: oid.optional() }).strict();
export const posSaleSchema = z.object({
  body: z.object({
    requestId: z.string().trim().min(8).max(100),
    items: z.array(z.object({ bookId: oid, quantity: qty, discountAmount: money.optional(), discountPercent: z.number().min(0).max(100).optional(), unitPriceOverride: money.optional(),
      // offline bills: the signed price the counter PC was given
      priceProof: z.object({ mrp: z.number().min(0), wholesale: z.number().min(0).nullable().optional(), token: z.string().max(200) }).strict().optional(),
    }).strict()).min(1).max(200),
    offline: z.object({ billNumber: z.string().trim().min(3).max(40), soldAt: z.string().datetime(), total: money }).strict().optional(),
    newCustomer: z.object({ key: z.string().trim().min(6).max(60), name: z.string().trim().min(2).max(100), phone, address: z.string().trim().max(300) }).strict().optional(),
    orderDiscount: money.optional(),
    orderDiscountPercent: z.number().min(0).max(100).optional(),
    priceList: z.enum(['retail', 'wholesale']).optional(),
    source: z.enum(['shop', 'facebook', 'rokomari', 'wafilife', 'phone', 'other']).optional(), // where the sale came from
    customerId: oid.optional(),          // omit for a walk-in customer (no record is created)
    addressIndex: z.number().int().min(0).max(20).optional(),
    salesExecutiveId: oid.optional(),
    payments: z.array(payLine).max(5).optional(),
  }).strict(),
});
export const editInvoiceSchema = z.object({
  body: z.object({
    reason: z.string().trim().min(3).max(300),
    items: z.array(z.object({ bookId: oid, quantity: qty, discountAmount: money.optional(), discountPercent: z.number().min(0).max(100).optional() }).strict()).min(1).max(200),
    orderDiscount: money.optional(),
    orderDiscountPercent: z.number().min(0).max(100).optional(),
  }).strict(),
});
const quoteItem = z.object({ bookId: oid, quantity: qty, discountAmount: money.optional(), discountPercent: z.number().min(0).max(100).optional(), unitPriceOverride: money.optional() }).strict();
const quoteFields = {
  priceList: z.enum(['retail', 'wholesale']).optional(),
  customerId: oid.nullable().optional(),
  customerName: text(100).optional(), customerPhone: text(20).optional(), customerAddress: text(300).optional(),
  items: z.array(quoteItem).min(1).max(200),
  orderDiscount: money.optional(), orderDiscountPercent: z.number().min(0).max(100).optional(),
  validUntil: z.coerce.date(),
  notes: text(1000).optional(),
};
export const quotationCreateSchema = z.object({ body: z.object({ requestId: z.string().trim().min(8).max(100), ...quoteFields }).strict() });
export const quotationUpdateSchema = z.object({ body: z.object(quoteFields).strict() });
export const quotationActionSchema = z.object({ body: z.object({ reason: text(300).optional(), payments: z.array(payLine).max(5).optional() }).strict() });

const bannerFields = {
  title: text(120).optional(), description: text(300).optional(),
  theme: z.enum(['green', 'gold', 'dark', 'light', 'custom']).optional(),
  bgColor: text(7).optional(), textColor: text(7).optional(),
  ctaText: text(30).optional(), ctaLink: text(300).optional(),
  desktopImageUrl: z.string().trim().max(500).optional(), mobileImageUrl: z.string().trim().max(500).optional(),
  order: z.number().int().min(0).max(10000).optional(),
  startsAt: z.coerce.date().nullable().optional(), endsAt: z.coerce.date().nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
};
export const bannerCreateSchema = z.object({ body: z.object(bannerFields).strict() });
export const bannerUpdateSchema = z.object({ body: z.object(bannerFields).partial().strict().refine((b) => Object.keys(b).length > 0, 'Nothing to update') });
export const bannerReorderSchema = z.object({ body: z.object({ ids: z.array(oid).min(1).max(100) }).strict() });

export const settlementSchema = z.object({
  body: z.object({ requestId: z.string().trim().min(8).max(100), ...payLine.shape }).strict(),
});

export const verifySchema = z.object({ body: z.object({ status: z.enum(['verified', 'rejected']), reason: text(300).optional() }).strict() });
export const reverseSchema = z.object({ body: z.object({ reason: z.string().trim().min(3).max(300) }).strict() });

export const expenseEditSchema = z.object({
  body: z.object({
    category: z.string().trim().min(2).max(60).optional(), description: z.string().trim().min(2).max(300).optional(),
    amount: positive.optional(), reason: text(300).optional(),
  }).strict(),
});

export const returnSchema = z.object({
  body: z.object({
    requestId: z.string().trim().min(8).max(100),
    invoiceId: oid, reason: z.string().trim().min(3).max(300),
    items: z.array(z.object({ bookId: oid, quantity: qty, condition: z.enum(['sellable', 'damaged']) }).strict()).min(1).max(200),
    refund: z.object({ method: methods, accountId: oid.optional(), transactionReference: text(100).optional() }).strict().optional(),
  }).strict(),
});

export const expenseSchema = z.object({
  body: z.object({
    requestId: z.string().trim().min(8).max(100),
    kind: z.enum(['expense', 'owner_withdrawal']).optional(), // owner_withdrawal = money the owner takes out (not a business expense)
    category: z.string().trim().min(2).max(60), description: z.string().trim().min(2).max(300),
    amount: positive, paymentMethod: methods, accountId: oid.optional(),
    expenseDate: z.coerce.date().optional(), reference: text(100).optional(),
  }).strict(),
});

export const accountSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80),
    type: z.enum(['cash', 'bank', 'mobile_financial_service']),
    provider: z.enum(['bkash', 'rocket', 'nagad']).nullable().optional(),
    openingBalance: z.number().finite().optional(),
  }).strict().refine((b) => (b.type === 'mobile_financial_service') === !!b.provider, 'Mobile accounts need a provider; other types must not have one'),
});

export const customerSchema = z.object({
  body: z.object({ name: z.string().trim().min(2).max(100), phone: mobile, email: z.string().trim().email().optional().or(z.literal('')), address: text(300).optional(), notes: text(500).optional() }).strict(),
});
// staff edit of a customer profile: any subset of the fields, at least one
export const customerEditSchema = z.object({ body: customerSchema.shape.body.partial() });
export const profileSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(100), phone,
    addresses: z.array(z.object({ label: text(30), address: z.string().trim().min(5).max(300), area: z.string().trim().min(2).max(60), isDefault: z.boolean().optional() }).strict()).max(10),
  }).partial().strict(),
});

export const supportSchema = z.object({
  body: z.object({ name: z.string().trim().min(2).max(100), email: z.string().trim().email(), phone: phone.optional(), message: z.string().trim().min(5).max(2000) }).strict(),
});

export const rangeQuery = z.object({
  query: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).passthrough(),
});

export const assignCustomerSchema = z.object({
  body: z.object({ customerId: oid, addressIndex: z.number().int().min(0).max(20).optional(), reason: z.string().trim().min(3).max(300) }).strict(),
});

export const uploadCoverSchema = z.object({
  body: z.object({ image: z.string().min(100).max(4_300_000), name: z.string().trim().max(80).optional() }).strict(),
});

export const bookImportSchema = z.object({
  body: z.object({ file: z.string().min(100).max(4300000), commit: z.boolean().optional(), publish: z.boolean().optional() }).strict(),
});

export const discountSchema = z.object({
  body: z.object({
    ids: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(5000).optional(), all: z.boolean().optional(), remove: z.boolean().optional(),
    type: z.enum(['percent', 'amount']).optional(), value: z.number().positive().optional(),
    name: z.string().trim().max(80).optional(), endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  }).strict().refine((b) => b.remove || (b.type && b.value), { message: 'Choose a discount' }),
});

export const bulkStockSchema = z.object({
  body: z.object({
    reason: z.string().trim().min(3).max(300),
    items: z.array(z.object({ bookId: oid, quantity: z.number().int().min(1).max(100000), unitCost: positive }).strict()).min(1).max(100),
  }).strict(),
});
