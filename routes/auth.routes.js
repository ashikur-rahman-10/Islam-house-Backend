import { Router } from 'express';
import { requireAuth, verifyFirebase } from '../middleware/auth.js';
import { resolveUser, toSafeUser } from '../services/userService.js';
import { getEffectivePermissions } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

const router = Router();

// First login: creates a customer account (or links a pre-created staff account)
router.post('/register', verifyFirebase, asyncHandler(async (req, res) => {
  const user = await resolveUser(req.firebase, { createCustomer: true });
  if (!user) throw new AppError(409, 'This email is already linked to another account');
  if (user.status !== 'active') throw new AppError(403, 'This account is disabled');
  res.json({ user: toSafeUser(user), permissions: getEffectivePermissions(user) });
}));

// Frontend calls this after login to get role + permissions
router.get('/me', requireAuth, (req, res) => {
  res.json({ user: toSafeUser(req.user), permissions: req.user.effectivePermissions });
});

export default router;
