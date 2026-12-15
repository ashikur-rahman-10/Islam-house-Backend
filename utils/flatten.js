// { a: { b: 1 } } -> { 'a.b': 1 }  (for partial $set updates of nested settings)
export function flatten(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      flatten(v, key, out);
    } else {
      out[key] = v;
    }
  }
  return out;
}
