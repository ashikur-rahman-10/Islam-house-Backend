import { z } from 'zod';

export const listAuditSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    entityType: z.string().trim().optional(),
    action: z.string().trim().optional(),
    actorId: z.string().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  }),
});
