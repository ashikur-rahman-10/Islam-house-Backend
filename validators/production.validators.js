import { z } from 'zod';
import { oid } from './schemas.js';
import { COST_CATEGORY_IDS } from '../config/productionCategories.js';

const amount = z.number().finite().positive().max(100000000);
const text = (max) => z.string().trim().max(max);
const pay = z.object({
  amount, method: z.enum(['cash', 'bank', 'bkash', 'rocket', 'nagad']), accountId: oid.optional(), reference: text(100).optional(),
}).strict();

export const createJobSchema = z.object({
  body: z.object({ bookId: oid, title: text(200).optional(), plannedCopies: z.number().int().min(1).max(10000000), note: text(500).optional() }).strict(),
});
export const addLineSchema = z.object({
  body: z.object({ category: z.enum(COST_CATEGORY_IDS), vendorId: oid, description: text(200).optional(), amount, pay: pay.optional() }).strict(),
});
export const payLineSchema = z.object({ body: pay });
export const completeJobSchema = z.object({
  body: z.object({ goodCopies: z.number().int().min(1).max(10000000), expiryDate: z.coerce.date().optional() }).strict(),
});

// ---- moving data from the old software ----
export const importSchema = z.object({
  body: z.object({
    type: z.enum(['customer_dues', 'supplier_balances', 'sales_history']),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]).nullable())).min(1).max(500),
    dryRun: z.boolean().optional(),
  }).strict(),
});
export const supplierOpeningSchema = z.object({
  body: z.object({ supplierId: oid, balance: z.number().finite().min(-100000000).max(100000000), reason: z.string().trim().min(3).max(300) }).strict(),
});
