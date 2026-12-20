import { Router } from 'express';
import { P, PRIVILEGED_ROLES, ROLES, STAFF_ROLES, SENSITIVE_PERMISSIONS, checkPermissionGrant, deriveOverrides, getEffectivePermissions } from '../config/permissions.js';
import { getCollections, runInTransaction } from '../config/db.js';
import { normalizeUsername, passwordResetProblem, statusChangeProblem, toEmployeeView } from '../config/employeeAuth.js';
import { requireAuth } from '../middleware/auth.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { createEmployeeSchema, updateEmployeeSchema, statusSchema, resetPasswordSchema, listEmployeesSchema } from '../validators/employee.validators.js';
import { logAudit } from '../services/auditService.js';
import { revokeAllSessions } from '../services/employeeAuthService.js';
import { setEmployeeActive } from '../services/employeeAdminService.js';
import { generateTempPassword, hashPassword, passwordProblems } from '../utils/password.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { toObjectId } from '../utils/objectId.js';

const router = Router();
router.use(requireAuth, authorize(P.EMPLOYEES_MANAGE));

const isSuper = (u) => u.role === ROLES.SUPER_ADMIN;
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const dupMessage = (e) => (e?.code === 11000 ? (String(e.message).includes('username') ? 'This username is already taken' : 'This email is already used by another account') : null);

// ---- list: search, filters, pages ------------------------------------------------------------
router.get('/', validate(listEmployeesSchema), asyncHandler(async (req, res) => {
  const { users } = getCollections();
  const { page, limit, q, role, status } = req.query;
  const filter = { role: role ? role : { $in: STAFF_ROLES } };
  if (status) filter.status = status;
  if (q) { const r = new RegExp(esc(q), 'i'); filter.$or = [{ name: r }, { username: r }]; }
  const [rows, total] = await Promise.all([
    users.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    users.countDocuments(filter),
  ]);
  res.json({ items: rows.map((u) => ({ ...toEmployeeView(u), effectivePermissions: getEffectivePermissions(u) })), total, page, pages: Math.ceil(total / limit) });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  const u = await getCollections().users.findOne({ _id: toObjectId(req.params.id), role: { $in: STAFF_ROLES } });
  if (!u) throw new AppError(404, 'Employee not found');
  res.json({ ...toEmployeeView(u), effectivePermissions: getEffectivePermissions(u) });
}));

// what the employee did (their own actions), newest first
router.get('/:id/activity', asyncHandler(async (req, res) => {
  const { auditLogs, users } = getCollections();
  const id = toObjectId(req.params.id);
  if (!(await users.findOne({ _id: id, role: { $in: STAFF_ROLES } }, { projection: { _id: 1 } }))) throw new AppError(404, 'Employee not found');
  const page = Math.max(1, Number(req.query.page) || 1); const limit = 25;
  const [items, total] = await Promise.all([
    auditLogs.find({ actorId: id }).project({ action: 1, module: 1, entityType: 1, entityId: 1, createdAt: 1, ip: 1, reason: 1 }).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    auditLogs.countDocuments({ actorId: id }),
  ]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) });
}));

// ---- create: username + password, no Firebase, no email needed ----------------------------------
router.post('/', validate(createEmployeeSchema), asyncHandler(async (req, res) => {
  const { users } = getCollections();
  const { name, username, password, confirmPassword, email, phone, role, permissions: desired, templateId, teamId, forcePasswordChange } = req.body;

  if (PRIVILEGED_ROLES.includes(role) && !isSuper(req.user)) throw new AppError(403, 'Only Super Admin can create Admin or Super Admin accounts');
  if (password !== confirmPassword) throw new AppError(400, 'The passwords do not match');
  const problems = passwordProblems(password, { username });
  if (problems.length) throw new AppError(400, problems.join('. '));

  let overrides = { permissions: [], deniedPermissions: [] };
  let grant = null;
  if (desired) {
    if (role === ROLES.SUPER_ADMIN) throw new AppError(400, 'Super Admin always has every permission');
    grant = checkPermissionGrant({ actor: req.user, target: { _id: 'new', role, permissions: [], deniedPermissions: [] }, desired });
    if (!grant.ok) throw new AppError(grant.status, grant.error);
    overrides = deriveOverrides(role, desired);
  }
  if (await users.findOne({ username }, { projection: { _id: 1 } })) throw new AppError(409, 'This username is already taken');

  const now = new Date();
  const doc = {
    firebaseUid: null, name, username, passwordHash: await hashPassword(password), phone, role, ...overrides,
    ...(email ? { email } : {}), // no email at all is fine: the field is simply absent
    templateId: templateId || null, teamId: teamId || null, status: 'active', tokenVersion: 0,
    mustChangePassword: forcePasswordChange !== false, passwordChangedAt: now, createdBy: req.user._id, createdAt: now, updatedAt: now,
  };
  try { doc._id = (await users.insertOne(doc)).insertedId; } catch (e) { const m = dupMessage(e); if (m) throw new AppError(409, m); throw e; }

  await logAudit({ actorId: req.user._id, action: 'employee.created', module: 'employees', entityType: 'user', entityId: doc._id, after: { name, username, role }, ip: req.ip });
  if (grant?.added.some((p) => SENSITIVE_PERMISSIONS.includes(p))) {
    await logAudit({ actorId: req.user._id, action: 'employee.permissions_changed', module: 'employees', entityType: 'user', entityId: doc._id, before: { effective: [] }, after: { added: grant.added.filter((p) => SENSITIVE_PERMISSIONS.includes(p)), sensitive: true }, ip: req.ip });
  }
  res.status(201).json(toEmployeeView(doc));
}));

// ---- active / inactive: soft deactivation, history is never deleted (see services/employeeAdminService.js) ----------
const setActive = setEmployeeActive;

const loadTarget = async (idParam) => {
  const target = await getCollections().users.findOne({ _id: toObjectId(idParam), role: { $in: STAFF_ROLES } });
  if (!target) throw new AppError(404, 'Employee not found');
  return target;
};

router.patch('/:id/status', validate(statusSchema), asyncHandler(async (req, res) => {
  const target = await loadTarget(req.params.id);
  await setActive({ actor: req.user, target, active: req.body.active, reason: req.body.reason || '', ip: req.ip });
  res.json(toEmployeeView(await getCollections().users.findOne({ _id: target._id })));
}));

// ---- password reset by an administrator (temporary password; the employee must change it) -------------
router.post('/:id/reset-password', validate(resetPasswordSchema), asyncHandler(async (req, res) => {
  const { users } = getCollections();
  const target = await loadTarget(req.params.id);
  const problem = passwordResetProblem({ actor: req.user, target });
  if (problem) throw new AppError(403, problem);
  if (!target.username) throw new AppError(400, 'This employee has no username yet. Add a username first.');
  const generated = !req.body.password;
  const plain = generated ? generateTempPassword() : req.body.password;
  const problems = passwordProblems(plain, { username: target.username });
  if (problems.length) throw new AppError(400, problems.join('. '));
  const passwordHash = await hashPassword(plain);
  await runInTransaction(async (session) => {
    const now = new Date();
    await users.updateOne({ _id: target._id }, { $set: { passwordHash, passwordChangedAt: now, mustChangePassword: req.body.forcePasswordChange !== false, updatedAt: now } }, { session });
    await revokeAllSessions(target._id, { session });
    await getCollections().loginAttempts.deleteOne({ _id: `u:${target.username}` }, { session });
    await logAudit({ actorId: req.user._id, action: 'employee.password_reset', module: 'employees', entityType: 'user', entityId: target._id, ip: req.ip }, { session });
  });
  // shown ONCE, only when we generated it; there is no notification system to send it, so hand it over in person
  res.json({ ok: true, ...(generated ? { temporaryPassword: plain } : {}) });
}));

// ---- edit profile / role / permissions ----------------------------------------------------------------
router.patch('/:id', validate(updateEmployeeSchema), asyncHandler(async (req, res) => {
  const { users } = getCollections();
  const id = toObjectId(req.params.id);
  const target = await loadTarget(req.params.id);
  const { role, status, username, permissions: desired, templateId } = req.body;

  if ((role || username) && String(target._id) === String(req.user._id)) throw new AppError(400, 'You cannot change your own role or username');
  if (PRIVILEGED_ROLES.includes(target.role) && !isSuper(req.user)) throw new AppError(403, 'Only Super Admin can modify Admin accounts');
  if (role && PRIVILEGED_ROLES.includes(role) && !isSuper(req.user)) throw new AppError(403, 'Only Super Admin can assign Admin or Super Admin roles');

  const removesSuper = target.role === ROLES.SUPER_ADMIN && role && role !== ROLES.SUPER_ADMIN;
  if (removesSuper) {
    const remaining = await users.countDocuments({ role: ROLES.SUPER_ADMIN, status: 'active', _id: { $ne: target._id } });
    if (remaining === 0) throw new AppError(400, 'At least one active Super Admin is required');
  }
  if (username && (await users.findOne({ username, _id: { $ne: id } }, { projection: { _id: 1 } }))) throw new AppError(409, 'This username is already taken');

  const { permissions: _p, templateId: _t, status: _s, ...plain } = req.body;
  const update = { ...plain, updatedAt: new Date() };
  if ('email' in plain && !plain.email) { delete update.email; } // empty email = no email

  let grant = null;
  const effectiveRole = role || target.role;
  if (desired) {
    grant = checkPermissionGrant({ actor: req.user, target: { ...target, role: target.role }, desired });
    if (!grant.ok) throw new AppError(grant.status, grant.error);
    Object.assign(update, deriveOverrides(effectiveRole, desired));
  } else if (role && role !== target.role) {
    Object.assign(update, { permissions: [], deniedPermissions: [] }); // a new role starts clean
  }
  if (templateId !== undefined) update.templateId = templateId;

  const unset = 'email' in plain && !plain.email ? { email: '' } : null;
  const roleChanged = role && role !== target.role;
  await runInTransaction(async (session) => {
    await users.updateOne({ _id: id }, { $set: update, ...(unset && { $unset: unset }) }, { session });
    // a different role or username means new rights: end old sessions so nobody keeps working with outdated ones
    if (roleChanged || grant?.added.length || grant?.removed.length) await revokeAllSessions(id, { session });
  }).catch((e) => { const m = dupMessage(e); if (m) throw new AppError(409, m); throw e; });
  const after = await users.findOne({ _id: id });
  const meta = { module: 'employees', entityType: 'user', entityId: id, ip: req.ip };

  if (roleChanged) await logAudit({ actorId: req.user._id, action: 'employee.role_changed', ...meta, before: { role: target.role }, after: { role: after.role } });
  if (username && username !== target.username) await logAudit({ actorId: req.user._id, action: 'employee.username_changed', ...meta, before: { username: target.username || null }, after: { username } });
  if ('name' in plain && plain.name !== target.name) await logAudit({ actorId: req.user._id, action: 'employee.updated', ...meta, before: { name: target.name }, after: { name: plain.name } });
  if ('teamId' in plain && (plain.teamId || null) !== (target.teamId || null)) await logAudit({ actorId: req.user._id, action: 'employee.team_changed', ...meta, before: { teamId: target.teamId || null }, after: { teamId: plain.teamId || null } });
  if ('dashboardCards' in plain) await logAudit({ actorId: req.user._id, action: 'employee.dashboard_cards_changed', ...meta, before: { cards: target.dashboardCards ?? null }, after: { cards: plain.dashboardCards } });
  if ('invoiceEditWindow' in plain && plain.invoiceEditWindow !== (target.invoiceEditWindow || null)) await logAudit({ actorId: req.user._id, action: 'employee.invoice_edit_window_changed', ...meta, before: { window: target.invoiceEditWindow || null }, after: { window: plain.invoiceEditWindow } });
  if (grant && (grant.added.length || grant.removed.length)) {
    await logAudit({ actorId: req.user._id, action: 'employee.permissions_changed', ...meta, before: { effective: getEffectivePermissions(target) }, after: { added: grant.added, removed: grant.removed, sensitive: grant.added.some((p) => SENSITIVE_PERMISSIONS.includes(p)) } });
  }
  // old clients that still send {status} on PATCH keep working, through the same safe path
  if (status && status !== target.status) await setActive({ actor: req.user, target, active: status === 'active', reason: '', ip: req.ip });
  res.json(toEmployeeView(await users.findOne({ _id: id })));
}));

export default router;
