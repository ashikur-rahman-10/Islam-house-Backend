// Explains why the backend cannot see your settings. Never prints secret values.
// Run from the backend folder:  npm run check:env
import fs from 'node:fs';
import path from 'node:path';

const dir = process.cwd();
const file = path.join(dir, '.env');
const say = (...a) => console.log(...a);
const bad = (m) => { say(`  PROBLEM: ${m}`); process.exitCode = 1; };

say(`Folder: ${dir}`);
const similar = fs.readdirSync(dir).filter((f) => /^\.?env/i.test(f));
say(`Env-like files here: ${similar.join(', ') || '(none)'}`);

if (!fs.existsSync(file)) {
  bad('there is no file named exactly ".env" in this folder.');
  if (similar.includes('.env.example')) say('  -> Run:  copy .env.example .env   then edit .env (not .env.example).');
  if (similar.some((f) => /^\.env\.(txt|example\.txt)$/i.test(f))) say('  -> Your file ends in .txt (Windows hides extensions). Rename it to exactly .env');
  say('  -> Make sure you are running the command inside the backend folder (the one with package.json and index.js).');
  process.exit();
}

const buf = fs.readFileSync(file);
say(`.env found (${buf.length} bytes)`);
if ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff)) {
  bad('the file is saved as UTF-16, which the backend cannot read. Open it in Notepad -> Save As -> Encoding: UTF-8.');
  process.exit();
}
const text = buf.toString('utf8').replace(/^\uFEFF/, '');
const env = {};
for (const line of text.split(/\r?\n/)) {
  const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
}
say(`Settings found (names only): ${Object.keys(env).join(', ') || '(none)'}`);

const uri = env.MONGODB_URI;
if (!uri) bad('MONGODB_URI line is missing, commented out with #, or has no value.');
else if (!/^mongodb(\+srv)?:\/\//.test(uri)) bad('MONGODB_URI must start with mongodb+srv:// (copy it from Atlas -> Connect -> Drivers).');
else if (/[<>]|xxxxx|cluster0\.x/i.test(uri)) bad('MONGODB_URI still has a placeholder (<cluster> or xxxxx). Paste the real host from Atlas -> Connect -> Drivers.');
else say('  MONGODB_URI looks fine');

const key = env.IMGBB_API_KEY;
if (!key) say('  IMGBB_API_KEY is empty (cover upload will be disabled until you add it)');
else if (/^https?:/i.test(key) || key.includes('=') || /\s/.test(key)) bad('IMGBB_API_KEY must be ONLY the key, not the whole link (the part after key=).');
else say('  IMGBB_API_KEY looks fine');

const p = env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json';
if (env.FIREBASE_SERVICE_ACCOUNT_JSON) say('  Firebase: using FIREBASE_SERVICE_ACCOUNT_JSON');
else if (fs.existsSync(path.resolve(dir, p))) say(`  Firebase key file found (${p})`);
else bad(`Firebase key file not found at ${p}. Download it from Firebase -> Project settings -> Service accounts.`);

say('\nChecking employee login (username + password)...');
const jwt = env.EMPLOYEE_JWT_SECRET || '';
if (!jwt) bad('EMPLOYEE_JWT_SECRET is missing. Employees cannot sign in with a username until it is set. Make one with:  node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
else if (jwt.length < 32) bad('EMPLOYEE_JWT_SECRET is too short (use at least 32 characters, the command above makes a good one).');
else say('  EMPLOYEE_JWT_SECRET looks fine');
if (env.ALLOW_FIREBASE_STAFF === 'false') say('  ALLOW_FIREBASE_STAFF=false: employees can ONLY sign in with username + password');
else say('  ALLOW_FIREBASE_STAFF is not "false": old staff accounts may still sign in with Google. Set it to false once every employee has a username.');

if (!process.exitCode) say('\nAll good. Now run:  npm run indexes');
