import { Router } from 'express';
import { requireAuth } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { loginSchema, changePasswordSchema } from '../validators/employee.validators.js';
import { getEffectivePermissions } from '../config/permissions.js';
import { toEmployeeView } from '../config/employeeAuth.js';
import { changeOwnPassword, login, logoutSession } from '../services/employeeAuthService.js';
import { logAudit } from '../services/auditService.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler as h } from '../utils/asyncHandler.js';

const router = Router();

// Public: username + password. Wrong details always get the same answer; repeated failures are slowed down and locked.
router.post('/login', validate(loginSchema), h(async (req, res) => {
  const r = await login({ username: req.body.username, password: req.body.password, ip: req.ip, userAgent: req.headers['user-agent'] });
  const view = toEmployeeView(r.user);
  res.json({ token: r.token, expiresAt: r.expiresAt, user: view, permissions: getEffectivePermissions(r.user), mustChangePassword: view.mustChangePassword });
}));

router.post('/logout', requireAuth, h(async (req, res) => {
  if (req.authType === 'employee') {
    await logoutSession(req.sessionId);
    await logAudit({ actorId: req.user._id, action: 'employee.logout', module: 'auth', entityType: 'user', entityId: req.user._id, ip: req.ip });
  }
  res.json({ ok: true });
}));

router.get('/me', requireAuth, h(async (req, res) => {
  if (req.authType !== 'employee') throw new AppError(400, 'Not an employee login');
  res.json({ user: toEmployeeView(req.user), permissions: req.user.effectivePermissions });
}));

router.post('/change-password', requireAuth, validate(changePasswordSchema), h(async (req, res) => {
  if (req.authType !== 'employee') throw new AppError(400, 'This account does not use a username and password');
  await changeOwnPassword({ user: req.user, ...req.body, ip: req.ip });
  res.json({ ok: true, reauthenticate: true }); // every old session was ended: log in again with the new password
}));

export default router;
