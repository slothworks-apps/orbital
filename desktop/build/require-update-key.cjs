// Run by `dist:win` before electron-builder: a released Windows build must
// carry the update feed's public key (electron-builder.yml
// `win.extraResources`), or it could never update. electron-builder would
// skip the missing file quietly; this does not. Local and CI packs
// (`dist:win:local`, `pack:win`) build without it, and never check.
const { createPublicKey } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, 'update-key.pub');
let pem;
try {
  pem = readFileSync(file, 'utf8');
} catch {
  console.error(`${file} is missing. A released Windows build carries the update feed's public key (PEM, SPKI, ed25519).`);
  process.exit(1);
}
let type;
try {
  type = createPublicKey(pem).asymmetricKeyType;
} catch (err) {
  console.error(`${file} is not a PEM public key: ${err.message}`);
  process.exit(1);
}
if (type !== 'ed25519') {
  console.error(`${file} is a ${type} key; the update feed is signed with ed25519.`);
  process.exit(1);
}
console.log(`carrying the update key ${file}`);
