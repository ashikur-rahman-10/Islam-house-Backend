import fs from 'node:fs';
import path from 'node:path';
import admin from 'firebase-admin';

// Accepts the service account as: raw JSON, the same JSON base64-encoded, or a path to the .json file.
// It can be in FIREBASE_SERVICE_ACCOUNT_JSON or (by mistake or on purpose) in FIREBASE_SERVICE_ACCOUNT_PATH.
function parseAccount(value) {
  const v = String(value).trim().replace(/^['"]|['"]$/g, '');
  if (v.startsWith('{')) return JSON.parse(v);
  if (v.length > 500 && /^[A-Za-z0-9+/=\s]+$/.test(v)) return JSON.parse(Buffer.from(v, 'base64').toString('utf8'));
  return JSON.parse(fs.readFileSync(path.resolve(v), 'utf8'));
}

function loadServiceAccount() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON || process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json';
  const acc = parseAccount(raw);
  if (typeof acc.private_key === 'string') acc.private_key = acc.private_key.replace(/\\n/g, '\n'); // keys pasted with literal \n
  return acc;
}

export function initFirebaseAdmin() {
  if (admin.apps.length) return admin;
  admin.initializeApp({ credential: admin.credential.cert(loadServiceAccount()) });
  return admin;
}

export const firebaseAuth = () => initFirebaseAdmin().auth();
