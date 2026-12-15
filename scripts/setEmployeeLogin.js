// Creates or updates the username + password login of ONE employee (use it for the first Super Admin).
// Nothing is hard-coded and no password is stored in any file. Run it on your own computer:
//
//   node scripts/setEmployeeLogin.js --email owner@example.com --username owner          (existing Super Admin, found by email)
//   node scripts/setEmployeeLogin.js --create --name "Owner" --username owner            (brand-new Super Admin, only if none exists)
//
// The password is asked for at the keyboard (hidden). For automation you may pass it in the ENV var EMPLOYEE_PASSWORD.
import 'dotenv/config';
import readline from 'node:readline';
import { connectDB, closeDB, getCollections } from '../config/db.js';
import { ROLES } from '../config/permissions.js';
import { normalizeUsername, usernameProblem } from '../config/employeeAuth.js';
import { hashPassword, passwordProblems } from '../utils/password.js';
import { normalizeEmail } from '../services/userService.js';

const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i > -1 ? process.argv[i + 1] : undefined; };
const flag = (name) => process.argv.includes(`--${name}`);

function askHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = rl._writeToOutput;
    rl._writeToOutput = (s) => { if (s.includes(question)) write.call(rl, s); }; // hide what is typed
    rl.question(question, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

async function main() {
  const username = normalizeUsername(arg('username'));
  const bad = usernameProblem(username);
  if (bad) throw new Error(bad);
  let password = process.env.EMPLOYEE_PASSWORD;
  if (!password) {
    password = await askHidden('New password (typing is hidden): ');
    if (password !== (await askHidden('Type it again: '))) throw new Error('The two passwords do not match');
  }
  const problems = passwordProblems(password, { username });
  if (problems.length) throw new Error(problems.join('. '));

  await connectDB();
  const { users } = getCollections();
  const now = new Date();
  const passwordHash = await hashPassword(password);
  const taken = await users.findOne({ username });

  if (flag('create')) {
    if (await users.findOne({ role: ROLES.SUPER_ADMIN })) throw new Error('A Super Admin already exists. Use --email to give that account a username instead (no duplicate Super Admin is created).');
    if (taken) throw new Error('This username is already taken');
    const name = arg('name') || username;
    const { insertedId } = await users.insertOne({ firebaseUid: null, name, username, passwordHash, phone: '', role: ROLES.SUPER_ADMIN, permissions: [], status: 'active', tokenVersion: 0, mustChangePassword: false, passwordChangedAt: now, createdAt: now, updatedAt: now });
    console.log(`Created Super Admin "${username}" (${insertedId}).`);
  } else {
    const email = normalizeEmail(arg('email'));
    if (!email) throw new Error('Give --email of the existing account (or use --create for the very first Super Admin)');
    const target = await users.findOne({ email });
    if (!target) throw new Error('No account with that email');
    if (target.role === ROLES.CUSTOMER) throw new Error('That is a customer account, not an employee');
    if (taken && String(taken._id) !== String(target._id)) throw new Error('This username is already taken');
    await users.updateOne({ _id: target._id }, { $set: { username, passwordHash, passwordChangedAt: now, mustChangePassword: false, updatedAt: now }, $inc: { tokenVersion: 1 } });
    await getCollections().employeeSessions.deleteMany({ userId: target._id });
    console.log(`"${target.name}" can now sign in at /employee-login with username "${username}". Old sessions were ended.`);
  }
  await closeDB();
}

main().catch((e) => { console.error('\nFAILED:', e.message); process.exit(1); });
