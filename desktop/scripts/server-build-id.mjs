// The server build id (spec 2026-10-20-update-restart-keeps-sessions-design
// § 1): a hash of everything the server process loads — its bundle, its
// migrations, the packages shipped beside it (read off the extraResources in
// electron-builder.yml, so a new one counts without being listed here), and
// the Electron whose Node runs it. Two builds with the same id can hand the
// server over across an update. Written to dist/, which electron-builder
// ships as Resources/server/build-id; without a built server (a dev build)
// nothing is written and the app treats the id as unknown.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(desktop, '..');
const out = join(desktop, 'dist', 'server-build-id');
const bundle = join(root, 'server', 'dist', 'index.mjs');

if (!existsSync(bundle)) {
  rmSync(out, { force: true });
  console.log('server-build-id: no server bundle, none written');
  process.exit(0);
}

function files(dir) {
  return readdirSync(dir).sort().flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

const hash = createHash('sha256');
for (const file of [bundle, ...files(join(root, 'server', 'drizzle'))]) {
  hash.update(relative(root, file)).update('\0').update(readFileSync(file)).update('\0');
}
const builder = readFileSync(join(desktop, 'electron-builder.yml'), 'utf8');
const packages = [...builder.matchAll(/from: \.\.\/node_modules\/(\S+)/g)].map((m) => m[1]).sort();
for (const pkg of [...packages, 'electron']) {
  const { version } = JSON.parse(readFileSync(join(root, 'node_modules', pkg, 'package.json'), 'utf8'));
  hash.update(`${pkg}@${version}\0`);
}
const id = hash.digest('hex').slice(0, 32);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${id}\n`);
console.log(`server-build-id: ${id}`);
