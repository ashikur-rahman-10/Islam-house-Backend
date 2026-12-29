import { z } from 'zod';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const auditReportSchema = z.object({
  query: z.object({
    group: z.string().trim().max(20).default('books'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    q: z.string().trim().max(100).optional(),
    from: day.optional(),
    to: day.optional(),
    format: z.enum(['xlsx']).optional(),
  }),
});
