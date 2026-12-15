// Returns { before, after } containing only the keys whose value actually changed (null when nothing changed).
export function changedFields(before, after, keys) {
  const b = {}; const a = {};
  for (const k of keys) {
    if (!(k in after)) continue;
    const x = before?.[k] ?? ''; const y = after[k] ?? '';
    if (String(x) !== String(y)) { b[k] = before?.[k] ?? ''; a[k] = after[k]; }
  }
  return Object.keys(a).length ? { before: b, after: a } : null;
}
