// Password hashing with scrypt (built into Node, deliberately slow, per-password random salt).
// No plain-text password is ever stored, logged or returned. Format: scrypt$N$r$p$salt$hash (all base64).
import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const N = 16384; const R = 8; const PAR = 1; const KEYLEN = 64;
const MAXMEM = 64 * 1024 * 1024;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, KEYLEN, { N, r: R, p: PAR, maxmem: MAXMEM });
  return `scrypt$${N}$${R}$${PAR}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password, stored) {
  try {
    const [alg, n, r, p, salt, hash] = String(stored).split('$');
    if (alg !== 'scrypt' || !salt || !hash) return false;
    const expected = Buffer.from(hash, 'base64');
    const key = await scrypt(password, Buffer.from(salt, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p), maxmem: MAXMEM });
    return key.length === expected.length && timingSafeEqual(key, expected);
  } catch {
    return false;
  }
}

// A real hash of a throw-away value: used so "unknown username" takes as long as "wrong password" (no username guessing by timing)
let dummy;
export const dummyHash = () => (dummy ??= hashPassword(randomBytes(12).toString('hex')));

const COMMON = new Set(['12345678', '123456789', '1234567890', '11111111', '00000000', 'password', 'password1', 'qwertyui', 'qwerty123', 'abcd1234', 'iloveyou', 'admin123', 'admin1234', 'welcome1', 'letmein1']);

/** Returns a list of problems (empty = acceptable). Rules are checked on the server, whatever the browser says. */
export function passwordProblems(password, { username = '' } = {}) {
  const p = [];
  if (typeof password !== 'string') return ['Password is required'];
  if (password.length < 8) p.push('Password must be at least 8 characters');
  if (password.length > 128) p.push('Password must be at most 128 characters');
  if (COMMON.has(password.toLowerCase())) p.push('This password is too common');
  if (username && password.toLowerCase().includes(String(username).toLowerCase()) && username.length >= 3) p.push('Password must not contain the username');
  if (password.length >= 8 && /^(.)\1+$/.test(password)) p.push('Password must not be one repeated character');
  return p;
}

// readable temporary password (no 0/O/1/l/I)
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
export const generateTempPassword = (len = 12) => Array.from({ length: len }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
