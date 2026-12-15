import { getCollections } from '../config/db.js';
import { redact } from '../utils/redact.js';

/**
 * log({ actorId, action: 'payment.reversed', entityType, entityId, before, after, reason }, { session })
 * Pass the Mongo session so the log is written inside the same transaction as the change.
 */
export async function logAudit(
  { actorId, action, entityType, entityId = null, before = null, after = null, reason = '', module = null, ip = '', meta = null },
  { session } = {},
) {
  const { auditLogs, users } = getCollections();
  // who did it, as they were at that moment: a later rename or deactivation never changes history
  let actorSnapshot = null;
  if (actorId) {
    const a = await users.findOne({ _id: actorId }, { projection: { name: 1, username: 1, role: 1 } });
    if (a) actorSnapshot = { employeeId: a._id, name: a.name, username: a.username || null, role: a.role };
  }
  await auditLogs.insertOne(
    {
      actorId, action, entityType, entityId,
      before: redact(before), after: redact(after), meta: redact(meta),
      module: module || String(action).split('.')[0], ip: String(ip || '').slice(0, 64), actorSnapshot,
      reason, createdAt: new Date(),
    },
    { session },
  );
}
