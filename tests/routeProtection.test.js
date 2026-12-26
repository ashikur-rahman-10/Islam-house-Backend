// Static audit: every route that is NOT on the public allow-list must sit behind requireAuth.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('routes');
const PUBLIC = new Set([
  'GET books.routes.js /', 'GET books.routes.js /bestsellers', 'GET books.routes.js /:slug', 'GET books.routes.js /prices',
  'GET catalog.routes.js /:type', 'GET settings.routes.js /public', 'GET invoices.routes.js /verify/:token',
  'POST support.routes.js /',
  'GET banners.routes.js /',
  'POST employeeAuth.routes.js /login',
]);

function routesOf(file) {
  const src = fs.readFileSync(path.join(dir, file), 'utf8');
  const useIdx = src.search(/router\.use\([^)]*requireAuth/);
  const found = [];
  for (const m of src.matchAll(/router\.(get|post|patch|put|delete)\(\s*'([^']*)'([\s\S]*?)(?=\nrouter\.|\nexport default)/g)) {
    const guarded = (useIdx !== -1 && m.index > useIdx) || /requireAuth|verifyFirebase/.test(m[3].split('=>')[0]);
    found.push({ key: `${m[1].toUpperCase()} ${file} ${m[2]}`, guarded });
  }
  return found;
}

test('only the intended routes are public', () => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.routes.js'));
  const open = files.flatMap(routesOf).filter((r) => !r.guarded).map((r) => r.key);
  const unexpected = open.filter((k) => !PUBLIC.has(k));
  assert.deepEqual(unexpected, [], `Unprotected routes: ${unexpected.join(', ')}`);
  const missing = [...PUBLIC].filter((k) => !open.includes(k));
  assert.deepEqual(missing, [], `Allow-list entries not found: ${missing.join(', ')}`);
});

test('every protected route also declares a permission or is self-service', () => {
  // routes that only need a logged-in user (customer self-service) - everything else needs authorize()
  const SELF = new Set(['auth.routes.js', 'orders.routes.js', 'customers.routes.js', 'employeeAuth.routes.js']); // employeeAuth: log out, view me, change MY password
  const lax = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.routes.js'))) {
    if (SELF.has(file)) continue;
    const src = fs.readFileSync(path.join(dir, file), 'utf8');
    const hasRouterLevel = /router\.use\([^)]*authorize/.test(src);
    for (const m of src.matchAll(/router\.(get|post|patch|put|delete)\(\s*'([^']*)'([\s\S]*?)(?=\nrouter\.|\nexport default)/g)) {
      const key = `${m[1].toUpperCase()} ${file} ${m[2]}`;
      if (PUBLIC.has(key)) continue;
      if (!hasRouterLevel && !/authorize\(|requireSuperAdmin|requireStaff/.test(m[3].split('=>')[0])) lax.push(key);
    }
  }
  assert.deepEqual(lax, [], `Routes without a permission check: ${lax.join(', ')}`);
});
