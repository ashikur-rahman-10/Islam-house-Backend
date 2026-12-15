import { AppError } from './AppError.js';

// Bangladesh has no DST, so a fixed +06:00 offset is exact.
const TZ = '+06:00';
const DAY = 24 * 60 * 60 * 1000;

export function parseDay(str, label) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str || '')) throw new AppError(400, `${label} must be YYYY-MM-DD`);
  const d = new Date(`${str}T00:00:00${TZ}`);
  if (Number.isNaN(d.getTime())) throw new AppError(400, `Invalid ${label}`);
  return d;
}

/** from/to are inclusive calendar days in Asia/Dhaka -> [start, endExclusive) */
export function dhakaRange(from, to) {
  const start = parseDay(from, 'from');
  const end = new Date(parseDay(to, 'to').getTime() + DAY);
  if (end <= start) throw new AppError(400, '"to" must not be before "from"');
  return { start, end };
}

export const todayDhaka = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());

export const monthStartDhaka = () => `${todayDhaka().slice(0, 8)}01`;
export const dhakaYear = () => Number(todayDhaka().slice(0, 4));
