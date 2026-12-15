import fs from 'node:fs';
import path from 'node:path';
import admin from 'firebase-admin';

function loadServiceAccount() {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  }
  const p = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json';
  return JSON.parse(fs.readFileSync(path.resolve(p), 'utf8'));
}

export function initFirebaseAdmin() {
  if (admin.apps.length) return admin;
  admin.initializeApp({ credential: admin.credential.cert(loadServiceAccount()) });
  return admin;
}

export const firebaseAuth = () => initFirebaseAdmin().auth();
