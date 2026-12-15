import { getCollections } from '../config/db.js';
import { defaultSettings } from '../config/defaultSettings.js';

const merge = (base, over) => {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && base[k] && typeof base[k] === 'object'
      ? merge(base[k], v) : v;
  }
  return out;
};

export async function getSettings({ session } = {}) {
  const doc = await getCollections().settings.findOne({ _id: 'app-settings' }, { session });
  return { _id: 'app-settings', ...merge(defaultSettings, doc) };
}
