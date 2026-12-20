import { ROLES, STAFF_ROLES } from './permissions.js';

export const normalizeUsername = (u) => String(u ?? '').trim().toLowerCase();
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,29}$/;
export const usernameProblem = (u) => (USERNAME_RE.test(u) ? null : 'Username must be 3-30 characters: letters, numbers, dot, dash or underscore');

// ---- login throttling (pure) --------------------------------------------------------------------
export const LIMITS = {
  user: { max: 5, windowMs: 15 * 60 * 1000 },   // 5 wrong passwords for one username -> locked for the rest of the window
  ip: { max: 30, windowMs: 15 * 60 * 1000 },    // one address trying many usernames
};

export function blockState(rec, limit, now = Date.now()) {
  if (!rec || new Date(rec.resetAt).getTime() <= now) return { blocked: false, retryAfterSec: 0 };
  const blocked = rec.count >= limit.max;
  return { blocked, retryAfterSec: blocked ? Math.ceil((new Date(rec.resetAt).getTime() - now) / 1000) : 0 };
}

// ---- who may do what to whom (pure) --------------------------------------------------------------
export const isStaffRole = (role) => STAFF_ROLES.includes(role);

/**
 * May `actor` change the active/inactive state of `target`?  Returns null when allowed, or an error text.
 * `otherActiveSuperAdmins` = how many OTHER active Super Admins exist.
 */
export function statusChangeProblem({ actor, target, active, otherActiveSuperAdmins }) {
  if (String(actor._id) === String(target._id)) return 'You cannot change your own account status';
  if ([ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(target.role) && actor.role !== ROLES.SUPER_ADMIN) return 'Only Super Admin can change an Admin or Super Admin account';
  if (!active && target.role === ROLES.SUPER_ADMIN && otherActiveSuperAdmins < 1) return 'At least one active Super Admin is required';
  return null;
}

/** May `actor` reset `target`'s password? Admin/Super Admin passwords: Super Admin only. Never your own through this route. */
export function passwordResetProblem({ actor, target }) {
  if (String(actor._id) === String(target._id)) return 'Use "Change password" for your own account';
  if ([ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(target.role) && actor.role !== ROLES.SUPER_ADMIN) return 'Only Super Admin can reset an Admin or Super Admin password';
  return null;
}

export const employeeSnapshot = (u) => (u ? { employeeId: u._id, name: u.name, username: u.username || null, role: u.role } : null);

// What the API shows about an employee. NEVER includes passwordHash, tokenVersion or anything secret.
export const toEmployeeView = (u) => ({
  _id: u._id, name: u.name, username: u.username || null, email: u.email || '', phone: u.phone || '', role: u.role,
  permissions: u.permissions || [], deniedPermissions: u.deniedPermissions || [], templateId: u.templateId || null, teamId: u.teamId || null, invoiceEditWindow: u.invoiceEditWindow || null, dashboardCards: Array.isArray(u.dashboardCards) ? u.dashboardCards : null,
  status: u.status, isActive: u.status === 'active', hasPasswordLogin: !!u.passwordHash, loginMethod: u.passwordHash ? 'username' : 'firebase',
  mustChangePassword: !!u.mustChangePassword, createdAt: u.createdAt, createdBy: u.createdBy || null,
  lastLoginAt: u.lastLoginAt || null, lastActivityAt: u.lastActivityAt || null, passwordChangedAt: u.passwordChangedAt || null,
  deactivatedAt: u.deactivatedAt || null, deactivatedBy: u.deactivatedBy || null, deactivationReason: u.deactivationReason || '',
});
