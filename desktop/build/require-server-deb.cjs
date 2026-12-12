// Run by the `dist:win*` scripts before electron-builder: the Windows
// installer carries the `orbital` server package (electron-builder.yml
// `win.extraResources`), and a build without it would install a shell with
// no server to run. electron-builder skips a missing `from` quietly; this
// does not.
//
// The package is copied to dist/server/orbital.deb, the fixed path the config
// names: electron-builder resolves a `from` against the project directory
// even when a macro expands it to an absolute path, so the path in
// ORBITAL_SERVER_DEB cannot be handed to it as it is.
const { copyFileSync, existsSync, mkdirSync, statSync } = require('node:fs');
const path = require('node:path');

const deb = process.env.ORBITAL_SERVER_DEB;
if (!deb) {
  console.error(
    'ORBITAL_SERVER_DEB is not set. The Windows installer carries the orbital server package:\n' +
      'build it (node scripts/build-deb.mjs) and set ORBITAL_SERVER_DEB to the .deb it wrote.',
  );
  process.exit(1);
}
const source = path.resolve(deb);
if (!existsSync(source) || !statSync(source).isFile() || !source.endsWith('.deb')) {
  console.error(`ORBITAL_SERVER_DEB is not a .deb file: ${source}`);
  process.exit(1);
}
const staged = path.join(__dirname, '..', 'dist', 'server', 'orbital.deb');
mkdirSync(path.dirname(staged), { recursive: true });
copyFileSync(source, staged);
console.log(`carrying the server package ${source}`);
