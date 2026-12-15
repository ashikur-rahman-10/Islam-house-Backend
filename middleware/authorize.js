import { STAFF_ROLES, hasAnyPermission } from '../config/permissions.js';
import { AppError } from '../utils/AppError.js';

// authorize('books.manage', 'books.view') -> passes if the user has ANY of these
export const authorize = (...permissions) => (req, _res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  if (!hasAnyPermission(req.user, permissions)) {
    return next(new AppError(403, 'You do not have permission to do this'));
  }
  next();
};

export const requireStaff = (req, _res, next) => {
  if (!req.user) return next(new AppError(401, 'Authentication required'));
  if (!STAFF_ROLES.includes(req.user.role)) {
    return next(new AppError(403, 'Staff access only'));
  }
  next();
};

export const requireSuperAdmin = (req, _res, next) => {
  if (req.user?.role !== 'super_admin') {
    return next(new AppError(403, 'Super Admin only'));
  }
  next();
};
