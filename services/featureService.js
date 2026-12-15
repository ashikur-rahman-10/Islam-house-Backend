import { getCollections } from '../config/db.js';
import { FEATURES, resolveFlags, isEnabled, planFeatureChange } from '../config/features.js';
import { logAudit } from './auditService.js';
import { AppError } from '../utils/AppError.js';

const SETTINGS_ID = 'app-settings';

export async function getFlags() {
  const doc = await getCollections().settings.findOne({ _id: SETTINGS_ID }, { projection: { featureFlags: 1 } });
  return resolveFlags(doc?.featureFlags || {});
}

export const featureEnabled = async (key) => isEnabled(await getFlags(), key);

// live records that depend on a feature - none of the current flags have any; add here when a module with data is flagged
export async function featureUsage() {
  const { activeReservationCount } = await import('./quotationReservation.js');
  return { quotationReservation: await activeReservationCount() };
}

export async function changeFlags({ changes, confirm, actor }) {
  const current = await getFlags();
  const plan = planFeatureChange({ current, changes, usage: await featureUsage() });
  if (!plan.ok) throw new AppError(400, plan.errors.join('. '));
  if (plan.needsConfirm.length && confirm !== true) {
    const e = new AppError(409, 'Confirmation required');
    e.details = { needsConfirm: plan.needsConfirm };
    throw e;
  }
  const changed = Object.keys(changes).filter((k) => current[k] !== plan.next[k]);
  if (changed.length) {
    // turning reservations off must not leave stock locked behind a screen nobody can open
    if (changed.includes('quotationReservation') && !plan.next.quotationReservation) {
      const { releaseAllReservations } = await import('./quotationReservation.js');
      await releaseAllReservations(actor);
    }
    await getCollections().settings.updateOne({ _id: SETTINGS_ID }, { $set: { featureFlags: plan.next, updatedAt: new Date() } }, { upsert: true });
    await logAudit({
      actorId: actor._id, action: 'features.changed', entityType: 'settings', entityId: SETTINGS_ID,
      before: Object.fromEntries(changed.map((k) => [k, current[k]])), after: Object.fromEntries(changed.map((k) => [k, plan.next[k]])),
    });
  }
  return plan.next;
}

export const describeFeatures = (flags) => Object.entries(FEATURES).map(([key, f]) => ({ key, label: f.label, description: f.description, requires: f.requires, enabled: flags[key] }));
