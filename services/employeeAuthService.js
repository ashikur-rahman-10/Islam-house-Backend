import { randomBytes } from 'node:crypto';
import { getCollections, runInTransaction } from '../config/db.js';
import { LIMITS, blockState, normalizeUsername, isStaffRole } from '../config/employeeAuth.js';
import { AppError } from '../utils/AppError.js';
import { signJwt, verifyJwt } from '../utils/jwt.js';
import { dummyHash, hashPassword, passwordProblems, verifyPassword } from '../utils/password.js';
import { toObjectId } from '../utils/objectId.js';
import { logAudit } from './auditService.js';

const secret = () => process.env.EMPLOYEE_JWT_SECRET || '';
export const employeeAuthConfigured = () => secret().length >= 32;
const sessionHours = () => Math.min(72, Math.max(1, Number(process.env.EMPLOYEE_SESSION_HOURS) || 12));

// ---- throttling, kept in MongoDB so it works across serverless instances ------------------------
async function recordFailure(key, limit) {
  const { loginAttempts } = getCollections();
  const now = new Date();
  await loginAttempts.deleteOne({ _id: key, resetAt: { $lte: now } });
  const upsert = () => loginAttempts.updateOne({ _id: key }, { $inc: { count: 1 }, $setOnInsert: { resetAt: new Date(now.getTime() + limit.windowMs) } }, { upsert: true });
  try { await upsert(); } catch (e) { if (e.code === 11000) await upsert(); else throw e; }
}
const state = async (key, limit) => blockState(await getCollections().loginAttempts.findOne({ _id: key }), limit);

export async function login({ username, password, ip = '', userAgent = '' }) {
  if (!employeeAuthConfigured()) throw new AppError(503, 'Employee login is not set up on the server yet. Ask the administrator to set EMPLOYEE_JWT_SECRET.');
  const uname = normalizeUsername(username);
  if (!uname || typeof password !== 'string' || !password || password.length > 128) throw new AppError(400, 'Enter your username and password');

  const uKey = `u:${uname}`; const ipKey = `ip:${ip || 'unknown'}`;
  const [us, is] = await Promise.all([state(uKey, LIMITS.user), state(ipKey, LIMITS.ip)]);
  if (us.blocked || is.blocked) {
    const wait = Math.max(us.retryAfterSec, is.retryAfterSec);
    throw new AppError(429, `Too many failed attempts. Please try again in ${Math.ceil(wait / 60)} minute(s).`, { retryAfterSec: wait });
  }

  const { users, employeeSessions, loginAttempts } = getCollections();
  const user = await users.findOne({ username: uname });
  const staff = user && isStaffRole(user.role) && !!user.passwordHash;
  // always do one password check, so an unknown username is as slow as a wrong password
  const ok = await verifyPassword(password, staff ? user.passwordHash : await dummyHash());
  if (!staff || !ok) {
    await Promise.all([recordFailure(uKey, LIMITS.user), recordFailure(ipKey, LIMITS.ip)]);
    if (user) await logAudit({ actorId: user._id, action: 'employee.login_failed', module: 'auth', entityType: 'user', entityId: user._id, ip });
    throw new AppError(401, 'Invalid username or password');
  }
  if (user.status !== 'active') {
    await logAudit({ actorId: user._id, action: 'employee.login_blocked', module: 'auth', entityType: 'user', entityId: user._id, ip, reason: 'account deactivated' });
    throw new AppError(403, 'This account has been deactivated. Please contact your administrator.', { code: 'DEACTIVATED' });
  }

  await loginAttempts.deleteOne({ _id: uKey });
  const now = new Date();
  const sid = randomBytes(24).toString('hex');
  const expiresAt = new Date(now.getTime() + sessionHours() * 3600 * 1000);
  await employeeSessions.insertOne({ _id: sid, userId: user._id, createdAt: now, lastSeenAt: now, expiresAt, ip, userAgent: String(userAgent).slice(0, 200) });
  await users.updateOne({ _id: user._id }, { $set: { lastLoginAt: now, lastActivityAt: now } });
  const token = signJwt({ sub: String(user._id), sid, tv: user.tokenVersion || 0 }, { secret: secret(), expiresInSec: sessionHours() * 3600 });
  await logAudit({ actorId: user._id, action: 'employee.login', module: 'auth', entityType: 'user', entityId: user._id, ip });
  return { token, expiresAt, user: { ...user, lastLoginAt: now } };
}

/** Checks an employee token on every request. The database decides: active? same token version? session still open? */
export async function authenticateEmployee(token) {
  let body;
  try { body = verifyJwt(token, { secret: secret() }); } catch { throw new AppError(401, 'Invalid or expired token'); }
  const { users, employeeSessions } = getCollections();
  let id;
  try { id = toObjectId(body.sub); } catch { throw new AppError(401, 'Invalid or expired token'); }
  const [user, session] = await Promise.all([users.findOne({ _id: id }), employeeSessions.findOne({ _id: String(body.sid), userId: id })]);
  const now = Date.now();
  if (!user || !session || new Date(session.expiresAt).getTime() <= now) throw new AppError(401, 'Your session has ended. Please log in again.');
  if ((user.tokenVersion || 0) !== body.tv) throw new AppError(401, 'Your session has ended. Please log in again.');
  if (user.status !== 'active') throw new AppError(403, 'This account has been deactivated. Please contact your administrator.');
  if (!isStaffRole(user.role)) throw new AppError(403, 'Not an employee account');
  if (now - new Date(session.lastSeenAt).getTime() > 60000) { // "last activity", written at most once a minute
    const at = new Date();
    employeeSessions.updateOne({ _id: session._id }, { $set: { lastSeenAt: at } }).catch(() => {});
    users.updateOne({ _id: user._id }, { $set: { lastActivityAt: at } }).catch(() => {});
  }
  return { user, session };
}

export const logoutSession = (sid) => getCollections().employeeSessions.deleteOne({ _id: String(sid) });

/** Ends every open session of an employee and makes all their old tokens useless. */
export async function revokeAllSessions(userId, { session } = {}) {
  const { users, employeeSessions } = getCollections();
  await users.updateOne({ _id: userId }, { $inc: { tokenVersion: 1 } }, { session });
  await employeeSessions.deleteMany({ userId }, { session });
}

export async function changeOwnPassword({ user, currentPassword, newPassword, confirmPassword, ip }) {
  const { users } = getCollections();
  const row = await users.findOne({ _id: user._id });
  if (!row?.passwordHash) throw new AppError(400, 'This account does not use a username and password');
  const key = `cp:${user._id}`;
  const st = await state(key, LIMITS.user);
  if (st.blocked) throw new AppError(429, `Too many failed attempts. Please try again in ${Math.ceil(st.retryAfterSec / 60)} minute(s).`);
  if (!(await verifyPassword(String(currentPassword || ''), row.passwordHash))) {
    await recordFailure(key, LIMITS.user);
    throw new AppError(400, 'Your current password is not correct');
  }
  if (newPassword !== confirmPassword) throw new AppError(400, 'The new passwords do not match');
  if (newPassword === currentPassword) throw new AppError(400, 'Choose a password different from the current one');
  const problems = passwordProblems(newPassword, { username: row.username });
  if (problems.length) throw new AppError(400, problems.join('. '));
  const passwordHash = await hashPassword(newPassword);
  await runInTransaction(async (session) => {
    await users.updateOne({ _id: row._id }, { $set: { passwordHash, passwordChangedAt: new Date(), mustChangePassword: false, updatedAt: new Date() } }, { session });
    await revokeAllSessions(row._id, { session });
    await logAudit({ actorId: row._id, action: 'employee.password_changed', module: 'auth', entityType: 'user', entityId: row._id, ip }, { session });
  });
  await getCollections().loginAttempts.deleteOne({ _id: key });
}
