// On the 1st of each month the previous month is e-mailed as backup file(s).
// The mail account and the receiver come only from the server environment, so nobody can redirect the data from the panel.
import { gzipSync } from 'node:zlib';
import { BSON } from 'mongodb';
import { getCollections, getDb } from '../config/db.js';
import { AppError } from '../utils/AppError.js';
import { todayDhaka } from '../utils/dateRange.js';
import { BACKUP_COLLECTIONS, BACKUP_FORMAT } from './backupService.js';
import { rangeFilter } from './backupRange.js';

const STATE = 'monthly-backup';
const FILE_BYTES = 60_000_000; // unzipped; zipped this stays well under the usual 25 MB mail limit
const LOCK_MS = 10 * 60 * 1000;

export function mailConfig(env = process.env) {
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS?.replace(/\s+/g, ''); // Google shows app passwords with spaces
  const to = (env.BACKUP_EMAIL_TO || env.SUPER_ADMIN_EMAIL || '').trim();
  return { configured: !!(user && pass && to), user, pass, to, host: env.SMTP_HOST || 'smtp.gmail.com', port: Number(env.SMTP_PORT) || 465 };
}

export function previousMonth(today = todayDhaka()) {
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const last = new Date(Date.UTC(y, m - 1, 0));
  const key = last.toISOString().slice(0, 7);
  return { key, from: `${key}-01`, to: last.toISOString().slice(0, 10) };
}

/** One or more complete backup files for the range. Login accounts are left out: a mailbox must not hold password hashes. */
export async function buildFiles({ key, from, to }, limit = FILE_BYTES) {
  const files = [];
  let parts = {};
  let bytes = 0;
  const close = () => {
    if (!Object.keys(parts).length) return;
    const body = Object.entries(parts).map(([n, list]) => `${JSON.stringify(n)}:[${list.join(',')}]`).join(',');
    files.push(`{"format":"${BACKUP_FORMAT}","version":1,"mode":"range","from":"${from}","to":"${to}","createdAt":"${new Date().toISOString()}","collections":{${body}}}`);
    parts = {};
    bytes = 0;
  };
  for (const name of BACKUP_COLLECTIONS.filter((n) => n !== 'users')) {
    for await (const d of getDb().collection(name).find(rangeFilter(name, { from, to })).sort({ _id: 1 })) {
      const text = JSON.stringify(BSON.EJSON.serialize(d, { relaxed: false }));
      if (bytes && bytes + text.length > limit) close();
      (parts[name] ||= []).push(text);
      bytes += text.length;
    }
  }
  close();
  return files.map((text, i) => ({
    filename: `backup-${key}${files.length > 1 ? `-part${i + 1}of${files.length}` : ''}.json.gz`,
    content: gzipSync(Buffer.from(text)),
  }));
}

async function smtpSend(config, message) {
  const { default: nodemailer } = await import('nodemailer');
  const transport = nodemailer.createTransport({ host: config.host, port: config.port, secure: config.port === 465, auth: { user: config.user, pass: config.pass } });
  await transport.sendMail(message);
}

export async function emailStatus() {
  const { configured, to } = mailConfig();
  const s = await getCollections().settings.findOne({ _id: STATE });
  return { configured, to: configured ? to : '', lastMonth: s?.sentMonth || null, lastSentAt: s?.sentAt || null, lastError: s?.lastError || '' };
}

async function mailMonth(month, { config, send }) {
  const files = await buildFiles(month);
  if (!files.length) return 0;
  for (const [i, file] of files.entries()) {
    await send(config, {
      from: config.user,
      to: config.to,
      subject: `Backup ${month.key}${files.length > 1 ? ` (${i + 1}/${files.length})` : ''}`,
      text: `Data backup for ${month.from} to ${month.to}.\nRestore it from Settings > Data backup. Keep this mail private.\nStaff and customer login accounts are not included.`,
      attachments: [file],
    });
  }
  return files.length;
}

/**
 * Sends last month once. Safe to call often: it does nothing when already sent, and a failed try is repeated next time.
 * force = the "Send now" button.
 */
export async function runMonthlyBackup({ force = false, send = smtpSend, config = mailConfig(), today = todayDhaka(), now = new Date() } = {}) {
  if (!config.configured) {
    if (force) throw new AppError(400, 'E-mail is not set up on the server (SMTP_USER, SMTP_PASS, BACKUP_EMAIL_TO)');
    return { sent: false, reason: 'not-configured' };
  }
  const month = previousMonth(today);
  const { settings } = getCollections();
  await settings.updateOne({ _id: STATE }, { $setOnInsert: { lockedUntil: new Date(0) } }, { upsert: true });
  // only one request at a time may send
  const claim = await settings.updateOne(
    { _id: STATE, lockedUntil: { $lt: now }, ...(!force && { sentMonth: { $ne: month.key } }) },
    { $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) } },
  );
  if (!claim.modifiedCount) {
    if (force) throw new AppError(409, 'A backup is being sent right now. Try again in a few minutes.');
    return { sent: false, reason: 'already-sent' };
  }
  try {
    const files = await mailMonth(month, { config, send });
    await settings.updateOne({ _id: STATE }, { $set: { sentMonth: month.key, sentAt: now, lastError: '', lockedUntil: new Date(0) } });
    return { sent: true, month: month.key, files };
  } catch (e) {
    console.error('Monthly backup failed:', e.message);
    await settings.updateOne({ _id: STATE }, { $set: { lastError: String(e.message).slice(0, 300), lockedUntil: new Date(0) } });
    if (force) throw new AppError(502, `The mail could not be sent: ${String(e.message).slice(0, 200)}`);
    return { sent: false, reason: 'failed' };
  }
}
