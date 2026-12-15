import crypto from 'node:crypto';

export const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = () => crypto.randomBytes(32).toString('base64url');

// Idempotency keys are scoped to the user so one user can never replay another's request
export const scopedKey = (user, key) => (key ? `${user._id}:${key}` : undefined);

export function paging(query, defaultLimit = 20) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(query.limit) || defaultLimit));
  return { page, limit, skip: (page - 1) * limit };
}

export const slugify = (text) =>
  String(text).trim().toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s-]/gu, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'book';
