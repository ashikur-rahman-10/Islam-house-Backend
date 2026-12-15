// Bangladeshi mobile numbers: keep what the user typed for display, search on a normalized digit string.
export function normalizePhone(raw = '') {
  let d = String(raw).replace(/\D/g, '');
  if (d.startsWith('880') && d.length >= 13) d = d.slice(2);   // 8801712345678 -> 01712345678
  if (d.length === 10 && d.startsWith('1')) d = `0${d}`;        // 1712345678   -> 01712345678
  return d;
}
// digits to search by (full or partial); returns '' if there is nothing searchable
export const searchDigits = (q = '') => String(q).replace(/\D/g, '');
