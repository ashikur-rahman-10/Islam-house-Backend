// Minimal HS256 JWT (no extra library). Employee tokens carry their own issuer + audience + type,
// so a Firebase customer token can never be mistaken for one, and the other way round.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const EMPLOYEE_ISSUER = 'ihp-employee-auth';
export const EMPLOYEE_AUDIENCE = 'ihp-admin-panel';
export const EMPLOYEE_TOKEN_TYPE = 'employee';

const b64u = (v) => Buffer.from(v).toString('base64url');
const sign = (data, secret) => createHmac('sha256', secret).update(data).digest();

export function signJwt(payload, { secret, expiresInSec, issuer = EMPLOYEE_ISSUER, audience = EMPLOYEE_AUDIENCE, now = Date.now() }) {
  if (!secret || secret.length < 32) throw new Error('JWT secret must be at least 32 characters');
  const iat = Math.floor(now / 1000);
  const body = { ...payload, typ: EMPLOYEE_TOKEN_TYPE, iss: issuer, aud: audience, iat, exp: iat + expiresInSec };
  const data = `${b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64u(JSON.stringify(body))}`;
  return `${data}.${sign(data, secret).toString('base64url')}`;
}

/** Returns the payload, or throws. Checks algorithm, signature, expiry, issuer, audience and type. */
export function verifyJwt(token, { secret, issuer = EMPLOYEE_ISSUER, audience = EMPLOYEE_AUDIENCE, now = Date.now() }) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('malformed');
  const [h, p, s] = parts;
  const header = JSON.parse(Buffer.from(h, 'base64url').toString());
  if (header.alg !== 'HS256') throw new Error('bad algorithm'); // never accept "none" or anything else
  const expected = sign(`${h}.${p}`, secret);
  const given = Buffer.from(s, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new Error('bad signature');
  const body = JSON.parse(Buffer.from(p, 'base64url').toString());
  if (body.iss !== issuer || body.aud !== audience || body.typ !== EMPLOYEE_TOKEN_TYPE) throw new Error('wrong token');
  if (typeof body.exp !== 'number' || body.exp * 1000 <= now) throw new Error('expired');
  return body;
}

// Looks at the token WITHOUT trusting it, only to decide which login system it belongs to.
export function isEmployeeToken(token) {
  try {
    const body = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString());
    return body?.iss === EMPLOYEE_ISSUER;
  } catch {
    return false;
  }
}
