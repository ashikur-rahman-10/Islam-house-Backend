import { z } from 'zod';
import { DASH_CARD_IDS } from '../config/dashboardCards.js';
import { STAFF_ROLES } from '../config/permissions.js';
import { USERNAME_RE } from '../config/employeeAuth.js';

const phone = z.string().trim().regex(/^01\d{9}$/, 'Phone must look like 01XXXXXXXXX');
const email = z.string().trim().toLowerCase().email().or(z.literal(''));
const username = z.string().trim().toLowerCase().regex(USERNAME_RE, 'Username must be 3-30 characters: letters, numbers, dot, dash or underscore');
const password = z.string().min(1).max(128);
const perms = z.array(z.string().max(60)).max(100);

export const loginSchema = z.object({ body: z.object({ username: z.string().trim().min(1).max(40), password }).strict() });

export const changePasswordSchema = z.object({
  body: z.object({ currentPassword: password, newPassword: password, confirmPassword: password }).strict(),
});

export const createEmployeeSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(100),
    username,
    password, confirmPassword: password,
    email: email.optional(), // optional: never needed to sign in
    phone: phone.optional().or(z.literal('')).default(''),
    role: z.enum(STAFF_ROLES),
    permissions: perms.optional(),
    templateId: z.string().max(80).nullable().optional(),
    teamId: z.string().trim().max(40).nullable().optional(),
    forcePasswordChange: z.boolean().optional(),
  }).strict(),
});

export const updateEmployeeSchema = z.object({
  params: z.object({ id: z.string() }),
  body: z.object({
    name: z.string().trim().min(2).max(100).optional(),
    username: username.optional(),
    email: email.optional(),
    phone: phone.optional(),
    role: z.enum(STAFF_ROLES).optional(),
    status: z.enum(['active', 'disabled']).optional(),
    // the FULL desired permission list (what the checkbox editor shows); the server derives extras/denials
    permissions: perms.optional(),
    templateId: z.string().max(80).nullable().optional(),
    teamId: z.string().trim().max(40).nullable().optional(),
    dashboardCards: z.array(z.enum(DASH_CARD_IDS)).max(30).nullable().optional(), // which dashboard cards this person sees (null = automatic by permissions)
    invoiceEditWindow: z.enum(['always', '30m', '6h', '1d', 'same_day']).optional(), // how long after an invoice is made this person may edit it
  }).strict().refine((b) => Object.keys(b).length > 0, 'Nothing to update'),
});

export const statusSchema = z.object({
  body: z.object({ active: z.boolean(), reason: z.string().trim().max(300).optional() }).strict(),
});

export const resetPasswordSchema = z.object({
  body: z.object({ password: password.optional(), generate: z.boolean().optional(), forcePasswordChange: z.boolean().optional() }).strict()
    .refine((b) => b.password || b.generate, 'Type a temporary password or choose "generate"'),
});

export const listEmployeesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    q: z.string().trim().max(60).optional(),
    role: z.enum(STAFF_ROLES).optional(),
    status: z.enum(['active', 'disabled']).optional(),
  }),
});
