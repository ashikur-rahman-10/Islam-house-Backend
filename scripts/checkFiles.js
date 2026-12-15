// Finds files that are missing OR out of date after copying only part of the project:
//   1. a file that something imports does not exist
//   2. a file exists but does not export the name another file imports (an older copy of that file)
// Run from the backend folder:  npm run check:files
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.name === 'node_modules' || e.name.startsWith('.git') ? [] : e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.js') ? [path.join(d, e.name)] : []);

const exportsOf = (src) => {
  const set = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+(\w+)/g)) set.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) m[1].split(',').forEach((x) => { const n = x.trim().split(/\s+as\s+/).pop(); if (n) set.add(n); });
  if (/export\s+default/.test(src)) set.add('default');
  return set;
};

const rel = (p) => path.relative(root, p).replaceAll('\\', '/');
const missing = new Map();   // file -> importers
const outdated = [];         // { file, name, by }
let checked = 0;
const cache = new Map();
for (const file of walk(root)) {
  const src = fs.readFileSync(file, 'utf8');
  for (const m of src.matchAll(/import\s+((?:(?!\bfrom\b)[^;])+?)\s+from\s+['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
    checked += 1;
    const spec = m[1]; const target = path.resolve(path.dirname(file), m[2] || m[3]);
    if (!fs.existsSync(target)) { missing.set(rel(target), [...(missing.get(rel(target)) || []), rel(file)]); continue; }
    if (!spec || spec.trim().startsWith('*') || !target.endsWith('.js')) continue;
    if (!cache.has(target)) cache.set(target, exportsOf(fs.readFileSync(target, 'utf8')));
    const have = cache.get(target);
    const named = spec.match(/\{([^}]*)\}/);
    if (named) for (const x of named[1].split(',')) {
      const n = x.trim().split(/\s+as\s+/)[0].trim();
      if (n && !have.has(n)) outdated.push({ file: rel(target), name: n, by: rel(file) });
    }
    const def = spec.split('{')[0].trim().replace(/,$/, '');
    if (def && !have.has('default')) outdated.push({ file: rel(target), name: 'default export', by: rel(file) });
  }
}

if (!missing.size && !outdated.length) console.log(`OK - all ${checked} file imports resolve and every imported name exists.`);
else {
  if (missing.size) {
    console.log(`MISSING ${missing.size} file(s) (copy them from the full project):\n`);
    for (const [f, by] of missing) console.log(` - ${f}   (needed by ${[...new Set(by)].join(', ')})`);
  }
  if (outdated.length) {
    console.log(`\nOUT OF DATE ${new Set(outdated.map((o) => o.file)).size} file(s) (they exist but are an older version - replace them with the new copy):\n`);
    for (const o of outdated) console.log(` - ${o.file}   (does not export "${o.name}", needed by ${o.by})`);
  }
  process.exitCode = 1;
}
