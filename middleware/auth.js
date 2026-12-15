import { firebaseAuth } from '../config/firebaseAdmin.js';
import { getEffectivePermissions } from '../config/permissions.js';
import { resolveUser } from '../services/userService.js';
import { authenticateEmployee } from '../services/employeeAuthService.js';
import { isEmployeeToken } from '../utils/jwt.js';
import { isStaffRole } from '../config/employeeAuth.js';
import { AppError } from '../utils/AppError.js';
import { asyncHandler } from '../utils/asyncHandler.js';

export async function verifyToken(req) {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw new AppError(401, 'Missing authorization token');
  try {
    return await firebaseAuth().verifyIdToken(token);
  } catch {
    throw new AppError(401, 'Invalid or expired token');
  }
}

// Only verifies the Firebase token (used for first-time customer registration)
export const verifyFirebase = asyncHandler(async (req, _res, next) => {
  req.firebase = await verifyToken(req);
  next();
});

// Verifies the token AND loads the database user (roles come from the DB, not the token)
const bearer = (req) => {
  const [scheme, token] = (req.headers.authorization || '').split(' ');
  return scheme === 'Bearer' && token ? token : null;
};
const stripSecrets = ({ passwordHash, ...rest }) => rest; // route handlers must never be able to leak the hash

// Two separate login systems, one guard:
//   employee token (username + password)  -> verified by us, account re-checked in the database on EVERY request
//   Firebase token (customers, and old staff accounts that still use Google) -> verified by Firebase Admin
export const requireAuth = asyncHandler(async (req, _res, next) => {
  const token = bearer(req);
  if (token && isEmployeeToken(token)) {
    const { user, session } = await authenticateEmployee(token);
    if (user.mustChangePassword && !req.originalUrl.startsWith('/api/employee-auth/')) {
      throw new AppError(403, 'You must set a new password before continuing', { code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    req.authType = 'employee';
    req.sessionId = session._id;
    req.user = { ...stripSecrets(user), effectivePermissions: getEffectivePermissions(user) };
    return next();
  }
  const decoded = await verifyToken(req);
  const user = await resolveUser(decoded);
  if (!user) throw new AppError(403, 'No account found for this login');
  if (user.status !== 'active') throw new AppError(403, 'This account is disabled');
  // once everybody has a username, set ALLOW_FIREBASE_STAFF=false: then Firebase can only ever mean "customer"
  if (isStaffRole(user.role) && process.env.ALLOW_FIREBASE_STAFF === 'false') {
    throw new AppError(403, 'Employees must sign in with their username and password', { code: 'USE_EMPLOYEE_LOGIN' });
  }
  req.authType = 'firebase';
  req.firebase = decoded;
  req.user = { ...stripSecrets(user), effectivePermissions: getEffectivePermissions(user) };
  next();
});
