import { getCollections } from '../config/db.js';
import { getEffectivePermissions } from '../config/permissions.js';

export const normalizeEmail = (e) => (e || '').trim().toLowerCase();

export function toSafeUser(u) {
  if (!u) return null;
  const { _id, name, email, phone, role, permissions, deniedPermissions, templateId, teamId, status, createdAt } = u;
  return { _id, name, email, phone, role, permissions, deniedPermissions: deniedPermissions || [], effectivePermissions: getEffectivePermissions(u), templateId: templateId || null, teamId: teamId || null, status, createdAt };
}

/**
 * Finds the DB user for a verified Firebase token.
 * - Existing user by firebaseUid -> returned
 * - Pre-created staff (firebaseUid: null) with the same verified email -> linked on first login
 * - createCustomer=true and nothing found -> creates a customer account
 */
export async function resolveUser(decoded, { createCustomer = false } = {}) {
  const { users, customers } = getCollections();

  let user = await users.findOne({ firebaseUid: decoded.uid });
  if (user) return user;

  const email = normalizeEmail(decoded.email);
  if (email && decoded.email_verified) {
    user = await users.findOneAndUpdate(
      { email, firebaseUid: null },
      { $set: { firebaseUid: decoded.uid, updatedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (user) return user;
  }

  if (!createCustomer) return null;

  const now = new Date();
  const doc = {
    firebaseUid: decoded.uid,
    name: decoded.name || email.split('@')[0] || 'Customer',
    email,
    phone: '',
    role: 'customer',
    permissions: [],
    status: 'active',
    createdAt: now,
    updatedAt: now,
  };
  try {
    const { insertedId } = await users.insertOne(doc);
    doc._id = insertedId;
    await customers.insertOne({
      userId: insertedId, name: doc.name, phone: '', email,
      addresses: [], status: 'active', createdAt: now,
    });
    return doc;
  } catch (err) {
    if (err.code === 11000) return users.findOne({ firebaseUid: decoded.uid });
    throw err;
  }
}
