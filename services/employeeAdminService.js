import { getCollections, runInTransaction } from '../config/db.js';
import { ROLES } from '../config/permissions.js';
import { statusChangeProblem } from '../config/employeeAuth.js';
import { AppError } from '../utils/AppError.js';
import { logAudit } from './auditService.js';
import { revokeAllSessions } from './employeeAuthService.js';

/**
 * Deactivate or reactivate an employee. This is a SOFT switch: the account stays in the database with all its history.
 * Their sessions end at once and every old token stops working. Sales, orders, invoices, payments and returns are never touched.
 */
export async function setEmployeeActive({ actor, target, active, reason = '', ip = '' }) {
  const { users } = getCollections();
  await runInTransaction(async (session) => {
    const others = await users.countDocuments({ role: ROLES.SUPER_ADMIN, status: 'active', _id: { $ne: target._id } }, { session });
    const problem = statusChangeProblem({ actor, target, active, otherActiveSuperAdmins: others });
    if (problem) throw new AppError(403, problem);
    const now = new Date();
    const set = active
      ? { status: 'active', reactivatedAt: now, reactivatedBy: actor._id, updatedAt: now }
      : { status: 'disabled', deactivatedAt: now, deactivatedBy: actor._id, deactivationReason: reason, updatedAt: now };
    await users.updateOne({ _id: target._id }, { $set: set }, { session });
    await revokeAllSessions(target._id, { session });
    await logAudit({ actorId: actor._id, action: active ? 'employee.reactivated' : 'employee.deactivated', module: 'employees', entityType: 'user', entityId: target._id, before: { status: target.status }, after: { status: set.status }, reason, ip }, { session });
  });
}
