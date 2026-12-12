#!/usr/bin/env node
// Signs the Windows update feed (spec 2026-12-12-windows-and-linux-desktop-design
// → Updates): the installer is not code-signed, so the app takes an update
// only when latest.yml carries a valid ed25519 signature by the key whose
// public half ships in the app (desktop/build/update-key.pub).
//
//   node scripts/sign-update.mjs sign (--key-file <pem> | --key-env <NAME>) --in <file> --out <sig>
//       <sig> is the base64 of the raw ed25519 signature over the exact bytes
//       of <file>. The key is a PKCS#8 PEM private key, from a file or from
//       the environment variable NAME (release.yml's win-publish passes the
//       secret WIN_UPDATE_SIGNING_KEY that way, so it never touches the disk).
//   node scripts/sign-update.mjs verify --pub <pem> --in <file> --sig <sig>
//       Exit 0 when <sig> is a valid signature of <file> by the SPKI PEM
//       public key <pub>, 1 when it is not.
/* global Buffer, console, process */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The base64 ed25519 signature of `data` by a PKCS#8 PEM private key. */
export function signData(data, privatePem) {
  const key = createPrivateKey(privatePem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`the key is ${key.asymmetricKeyType}, not ed25519`)
  return sign(null, data, key).toString('base64')
}

/** Whether `signature` (base64) is ed25519 over `data` by an SPKI PEM public key. */
export function verifyData(data, signature, publicPem) {
  const key = createPublicKey(publicPem)
  if (key.asymmetricKeyType !== 'ed25519') throw new Error(`the key is ${key.asymmetricKeyType}, not ed25519`)
  const raw = Buffer.from(String(signature).trim(), 'base64')
  if (raw.length !== 64) return false
  return verify(null, data, key, raw)
}

function flags(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument: ${argv[i]}`)
    out[argv[i].slice(2)] = argv[i + 1]
  }
  return out
}

function main(argv) {
  const f = flags(argv.slice(1))
  if (argv[0] === 'sign') {
    if (!f.in || !f.out || !(f['key-file'] || f['key-env'])) {
      throw new Error('usage: sign-update.mjs sign (--key-file <pem> | --key-env <NAME>) --in <file> --out <sig>')
    }
    const pem = f['key-file'] ? readFileSync(f['key-file'], 'utf8') : process.env[f['key-env']]
    if (!pem) throw new Error(`${f['key-env']} is not set`)
    writeFileSync(f.out, `${signData(readFileSync(f.in), pem)}\n`)
    console.log(`Signed ${f.in} into ${f.out}`)
    return
  }
  if (argv[0] === 'verify') {
    if (!f.pub || !f.in || !f.sig) throw new Error('usage: sign-update.mjs verify --pub <pem> --in <file> --sig <sig>')
    const ok = verifyData(readFileSync(f.in), readFileSync(f.sig, 'utf8'), readFileSync(f.pub, 'utf8'))
    console.log(`${f.sig} is ${ok ? '' : 'not '}a valid signature of ${f.in}`)
    process.exit(ok ? 0 : 1)
  }
  throw new Error('usage: sign-update.mjs sign … | verify …')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
}
