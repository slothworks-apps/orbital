#!/usr/bin/env node
// The apt repository the `orbital` package ships through (spec
// 2026-10-19-headless-server-design → The apt repository), and with it
// `orbital-desktop`, the window that depends on the same version of
// `orbital` (spec 2026-12-12-windows-and-linux-desktop-design → Linux): two suites
// (SUITES: `experimental`, where every release lands, and `stable`, which
// Promote fills — spec 2026-11-02-experimental-release-channel-design), one
// component (`main`), one architecture (`amd64`), one pool both suites share,
// every released version kept, each suite's Release file signed with the
// repository's key. It lives in an S3 bucket (a MinIO) served at
// apt.slothworks.io.
//
// The commands that write name their suite; the ones that read default to
// `stable`, the suite a server follows unless it chose experimental.
//
//   node scripts/apt-repo.mjs add --suite <suite> --deb <file> [--deb <file>] --packages <file|-> --out <dir>
//       The repository's new files in <dir>, to upload over the bucket:
//         pool/main/o/<package>/<each .deb>   (poolFor)
//         dists/<suite>/main/binary-amd64/Packages, Packages.gz,
//           and by-hash/SHA256/<hash> copies of both
//         dists/<suite>/Release, Release.gpg, InRelease
//         orbital.gpg                      the public key, binary
//       --packages is the suite's current Packages file (`-` for none, the
//       suite's first release); its entries are kept, so the pool on the
//       bucket is never downloaded or rewritten. A package of a version it
//       lists already is not added again (mergePackages), so a retry after a
//       half-finished upload adds only what is missing. The .debs of one call
//       carry one version, and `orbital-desktop` is never listed without the
//       `orbital` of its version (checkDepends). The key is the armored secret key
//       in APT_GPG_PRIVATE_KEY, its passphrase (if any) in APT_GPG_PASSPHRASE.
//       Needs dpkg-scanpackages and gpg.
//
//       Writes added=true|false to $GITHUB_OUTPUT when it is set.
//
//   node scripts/apt-repo.mjs promote --version <version> --from <Packages> --packages <file|-> --out <dir>
//       The `stable` index with <version> (a Debian version) added: the
//       entries of every package in PACKAGES that --from, the `experimental`
//       suite's Packages file, lists at that version (`orbital`, and
//       `orbital-desktop` from the first release that built it), taken as
//       they are into --packages, the `stable` one (`-` for none). No .deb is
//       touched: each entry names the pool file the release put there.
//       Writes dists/stable/… and orbital.gpg into <dir>, as `add` does, and
//       added=true|false to $GITHUB_OUTPUT. Run by .github/workflows/promote.yml.
//
//   node scripts/apt-repo.mjs resign --suite <suite> --packages <file|-> --out <dir>
//       The index for that Packages file signed again, nothing added: what
//       .github/workflows/apt-resign.yml runs so the Release never passes its
//       Valid-Until (APT_VALID_DAYS) between releases. `-` signs an empty
//       index, so a suite exists before its first release.
//
//   node scripts/apt-repo.mjs --check <version> [--suite <suite>] [--package <name>]… [--base <URL> | --file <Packages>]
//       Whether the suite (`stable` unless named) of the repository
//       (apt.slothworks.io unless --base) lists each --package (`orbital`
//       unless named; repeat it to ask for several) at <version>, a Debian
//       version (debVersion), in a Packages file its valid InRelease vouches
//       for (`check`); with --file, whether that Packages file lists it.
//       Exit 0 listed, 1 not listed, 2 the repository could not be asked.
//
//   node scripts/apt-repo.mjs --valid [--suite <suite>] [--base <URL>]
//       Whether the suite's index is there, matches its InRelease and has
//       not expired, whatever it lists. Exit codes as --check.
//
// Upload pool/ first, then the by-hash copies and the Packages files, then the
// Release files, so a client never reads an index that names a file not there
// yet.
/* global AbortSignal, Buffer, console, process, fetch */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

export const APT_URL = 'https://apt.slothworks.io'
export const STABLE = 'stable'
export const EXPERIMENTAL = 'experimental'
export const SUITES = [STABLE, EXPERIMENTAL]
export const COMPONENT = 'main'
export const ARCH = 'amd64'
// The packages a release publishes, in the order a suite lists them:
// `orbital-desktop` depends on the `orbital` of its own version.
export const PACKAGE = 'orbital'
export const DESKTOP_PACKAGE = 'orbital-desktop'
export const PACKAGES = [PACKAGE, DESKTOP_PACKAGE]

/** A package's directory in the pool both suites share, as Debian lays it out. */
export function poolFor(pkg) {
  if (!/^[a-z0-9][a-z0-9+.-]+$/.test(pkg ?? '')) throw new Error(`"${pkg}" is not a package name`)
  return `pool/${COMPONENT}/${pkg[0]}/${pkg}`
}

export const POOL = poolFor(PACKAGE)

export function checkSuite(suite) {
  if (!SUITES.includes(suite)) {
    throw new Error(`unknown suite "${suite}": one of ${SUITES.join(', ')}`)
  }
  return suite
}

/** The suite's Packages file, relative to the repository's root. */
export function packagesPath(suite) {
  return `dists/${checkSuite(suite)}/${COMPONENT}/binary-${ARCH}/Packages`
}

// A Packages file's entries: blank-line separated, `Field: value`, a line
// that starts with a space continues the field before it.
export function parsePackages(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((block) => block.replace(/^\n+|\n+$/g, ''))
    .filter((block) => block !== '')
    .map((raw) => {
      const fields = {}
      let last = null
      for (const line of raw.split('\n')) {
        if (/^[ \t]/.test(line)) {
          if (last) fields[last] += `\n${line}`
          continue
        }
        const colon = line.indexOf(':')
        if (colon <= 0) continue
        last = line.slice(0, colon).trim().toLowerCase()
        fields[last] = line.slice(colon + 1).trim()
      }
      return { raw, fields }
    })
}

export function listsVersion(text, version, pkg = PACKAGE) {
  return parsePackages(text).some((e) => e.fields.package === pkg && e.fields.version === version)
}

/** The packages of PACKAGES a Packages file lists at `version`, in PACKAGES order. */
export function listedPackages(text, version) {
  return PACKAGES.filter((pkg) => listsVersion(text ?? '', version, pkg))
}

// apt could never install an `orbital-desktop` whose `orbital` the suite
// does not have: its Depends names that exact version. An index that would
// list one is refused before it is signed.
export function checkDepends(text) {
  const entries = parsePackages(text)
  for (const e of entries) {
    if (e.fields.package !== DESKTOP_PACKAGE) continue
    if (!entries.some((o) => o.fields.package === PACKAGE && o.fields.version === e.fields.version)) {
      throw new Error(`${DESKTOP_PACKAGE} ${e.fields.version} would be listed without ${PACKAGE} ${e.fields.version}`)
    }
  }
  return text
}

// The current entries with the new one added. A version already listed is
// left as it is, the .deb clients may have fetched with it included: a run
// that repeats a release only signs the index again, which also mends a
// release whose upload stopped between the Packages and the Release files.
export function mergePackages(current, added) {
  const entry = parsePackages(added)
  if (entry.length !== 1) throw new Error(`expected one new Packages entry, got ${entry.length}`)
  const { package: pkg, version } = entry[0].fields
  const entries = parsePackages(current)
  const listed = entries.some((e) => e.fields.package === pkg && e.fields.version === version)
  const all = listed ? entries : [...entries, entry[0]]
  return { text: `${all.map((e) => e.raw).join('\n\n')}\n`, added: !listed, version }
}

// Promote's index: `stable` with the entries `experimental` lists for
// `version` added as they are, byte for byte, so they name the same pool
// files with the same hashes. Every package of PACKAGES experimental lists at
// that version moves together, so `orbital-desktop` never reaches stable
// without its `orbital`, nor is left behind; a version released before it
// existed carries `orbital` alone. A package `stable` lists already is left
// as it is (mergePackages).
export function promoteEntry({ from, into, version }) {
  const entries = parsePackages(from).filter(
    (e) => PACKAGES.includes(e.fields.package) && e.fields.version === version,
  )
  if (!entries.some((e) => e.fields.package === PACKAGE)) {
    throw new Error(`the experimental suite does not list ${PACKAGE} ${version}: nothing to promote`)
  }
  let text = into
  const added = []
  for (const pkg of PACKAGES) {
    const entry = entries.find((e) => e.fields.package === pkg)
    if (!entry) continue
    const merged = mergePackages(text, `${entry.raw}\n`)
    text = merged.text
    if (merged.added) added.push(pkg)
  }
  return { text: checkDepends(text), added: added.length > 0, packages: added, version }
}

// How long a signed Release stays valid. apt refuses an index past its
// Valid-Until, so a mirror or a man in the middle cannot keep serving an old
// index (and an old, vulnerable version) for ever. Every release signs the
// index again, and .github/workflows/apt-resign.yml does once a month without
// a release: 90 days outlast two missed monthly runs.
export const APT_VALID_DAYS = 90

// The Debian version of a desktop version: a semver prerelease (`-beta.1`)
// sorts after its release in Debian unless it is written with `~`.
export function debVersion(version) {
  return version.replaceAll('-', '~')
}

const rfc2822 = (date) => date.toUTCString().replace(/GMT$/, 'UTC')
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

// The suite's Release file over the index files, named relative to
// dists/<suite>/. SHA256 only, which every apt that reads by hash uses; with
// Acquire-By-Hash a client fetches each index by its hash, so an upload never
// shows it an index that does not match the Release it holds.
export function releaseFile(files, date, { suite = STABLE, validDays = APT_VALID_DAYS } = {}) {
  checkSuite(suite)
  const lines = [
    'Origin: Orbital',
    'Label: Orbital',
    `Suite: ${suite}`,
    `Codename: ${suite}`,
    `Date: ${rfc2822(date)}`,
    `Valid-Until: ${rfc2822(new Date(date.getTime() + validDays * 86_400_000))}`,
    `Architectures: ${ARCH}`,
    `Components: ${COMPONENT}`,
    'Acquire-By-Hash: yes',
    'Description: Orbital for Ubuntu',
    'SHA256:',
  ]
  for (const { name, data } of files) {
    lines.push(` ${sha256(data)} ${String(data.length).padStart(16)} ${name}`)
  }
  return `${lines.join('\n')}\n`
}


// What a Release or InRelease file says: each index's SHA256, and Valid-Until.
// The clear-signed wrapper of InRelease carries neither field, so it is read
// through.
export function parseRelease(text) {
  const hashes = new Map()
  let validUntil = null
  let inSha256 = false
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s/.test(line)) {
      if (!inSha256) continue
      const [hash, , name] = line.trim().split(/\s+/)
      if (hash && name) hashes.set(name, hash)
      continue
    }
    inSha256 = line === 'SHA256:'
    const valid = /^Valid-Until:\s*(.+)$/.exec(line)
    if (valid) validUntil = new Date(valid[1].replace(/UTC$/, 'GMT'))
  }
  return { sha256: hashes, validUntil }
}

function gpg(home, args, input) {
  return execFileSync('gpg', ['--homedir', home, '--batch', '--yes', ...args], {
    input,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
}

// Signs Release into InRelease and Release.gpg, and exports the public key.
function sign(dir, out) {
  const key = process.env.APT_GPG_PRIVATE_KEY
  if (!key) throw new Error('APT_GPG_PRIVATE_KEY is not set')
  const passphrase = process.env.APT_GPG_PASSPHRASE ?? ''
  const home = mkdtempSync(join(tmpdir(), 'orbital-gpg-'))
  try {
    gpg(home, ['--import'], key)
    const fpr = gpg(home, ['--list-secret-keys', '--with-colons'])
      .toString()
      .split('\n')
      .find((l) => l.startsWith('fpr:'))
      ?.split(':')[9]
    if (!fpr) throw new Error('APT_GPG_PRIVATE_KEY holds no secret key')
    const signing = [
      '--pinentry-mode',
      'loopback',
      '--passphrase-fd',
      '0',
      '--local-user',
      fpr,
      '--digest-algo',
      'SHA512',
    ]
    const release = join(dir, 'Release')
    gpg(home, [...signing, '--clearsign', '--output', join(dir, 'InRelease'), release], passphrase)
    gpg(home, [...signing, '--detach-sign', '--armor', '--output', join(dir, 'Release.gpg'), release], passphrase)
    writeFileSync(join(out, 'orbital.gpg'), gpg(home, ['--export', fpr]))
    // What apt does with the source's Signed-By: both signatures check against the published key.
    execFileSync('gpgv', ['--keyring', join(out, 'orbital.gpg'), join(dir, 'InRelease')], { stdio: 'ignore' })
    execFileSync('gpgv', ['--keyring', join(out, 'orbital.gpg'), join(dir, 'Release.gpg'), release], {
      stdio: 'ignore',
    })
    return fpr
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// One .deb's Packages entry, scanned where it is the only file, in its
// package's pool directory, so its Filename is relative to the repository's
// root.
function scanDeb(deb) {
  const pkg = execFileSync('dpkg-deb', ['--field', deb, 'Package'], { stdio: ['ignore', 'pipe', 'inherit'] })
    .toString()
    .trim()
  if (!PACKAGES.includes(pkg)) {
    throw new Error(`${basename(deb)} is the package "${pkg}", not one of ${PACKAGES.join(', ')}`)
  }
  const pool = poolFor(pkg)
  const scan = mkdtempSync(join(tmpdir(), 'orbital-scan-'))
  try {
    mkdirSync(join(scan, pool), { recursive: true })
    copyFileSync(deb, join(scan, pool, basename(deb)))
    const entry = execFileSync('dpkg-scanpackages', ['--multiversion', pool, '/dev/null'], {
      cwd: scan,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString()
    return { deb, pkg, pool, entry }
  } finally {
    rmSync(scan, { recursive: true, force: true })
  }
}

// `debs` are one release's packages: one version, each package once. Each is
// merged on its own, so a retry after an upload that stopped half way adds
// only a package the suite does not list yet, and copies only its .deb.
export function addRelease({ suite, debs, packages, out, now = new Date(), signed = true }) {
  checkSuite(suite)
  if (!debs?.length) throw new Error('no .deb to add')
  const scanned = debs.map(scanDeb).sort((a, b) => PACKAGES.indexOf(a.pkg) - PACKAGES.indexOf(b.pkg))
  if (new Set(scanned.map((s) => s.pkg)).size !== scanned.length) throw new Error('a package is given twice')
  const versions = new Set(scanned.map((s) => parsePackages(s.entry)[0]?.fields.version))
  if (versions.size !== 1) {
    throw new Error(`the .debs of one release carry one version, not ${[...versions].join(', ')}`)
  }

  let text = packages
  let version
  const added = []
  for (const { deb, pkg, pool, entry } of scanned) {
    const merged = mergePackages(text, entry)
    text = merged.text
    version = merged.version
    if (!merged.added) continue
    added.push(pkg)
    mkdirSync(join(out, pool), { recursive: true })
    copyFileSync(deb, join(out, pool, basename(deb)))
  }
  checkDepends(text)

  return {
    packages: text,
    added: added.length > 0,
    addedPackages: added,
    version,
    key: writeIndex({ suite, text, out, now, signed }),
  }
}

// The index for `text` in out/dists/<suite>: Packages, Packages.gz, their
// by-hash copies, the Release file and its signatures. Returns the signing
// key's fingerprint, or null unsigned.
export function writeIndex({ suite: name, text, out, now = new Date(), signed = true }) {
  const suite = join(out, 'dists', checkSuite(name))
  const index = `${COMPONENT}/binary-${ARCH}`
  const binary = join(suite, index)
  const byHash = join(binary, 'by-hash', 'SHA256')
  mkdirSync(byHash, { recursive: true })
  const plain = Buffer.from(text)
  const gz = gzipSync(plain, { level: 9 })
  for (const [name, data] of [['Packages', plain], ['Packages.gz', gz]]) {
    writeFileSync(join(binary, name), data)
    writeFileSync(join(byHash, sha256(data)), data)
  }
  writeFileSync(
    join(suite, 'Release'),
    releaseFile(
      [
        { name: `${index}/Packages`, data: plain },
        { name: `${index}/Packages.gz`, data: gz },
      ],
      now,
      { suite: name },
    ),
  )
  return signed ? sign(suite, out) : null
}

// The suite's Packages file as published, or null: there, the SHA256 its
// InRelease gives for it matches, and the InRelease is still valid. An index
// caught half uploaded, or expired, is null like a missing one.
export async function publishedPackages({ suite = STABLE, base = APT_URL, fetchFn = fetch, now = new Date() } = {}) {
  const path = packagesPath(suite)
  const get = async (path) => {
    const url = `${base}/${path}`
    const res = await fetchFn(url, { signal: AbortSignal.timeout(20_000) })
    // No index yet: the first release has not happened.
    if (res.status === 404) return null
    if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`)
    return Buffer.from(await res.arrayBuffer())
  }
  const [packages, inRelease] = await Promise.all([get(path), get(`dists/${suite}/InRelease`)])
  if (packages === null || inRelease === null) return null
  const release = parseRelease(inRelease.toString('utf8'))
  if (release.sha256.get(`${COMPONENT}/binary-${ARCH}/Packages`) !== sha256(packages)) return null
  if (release.validUntil !== null && !(release.validUntil > now)) return null
  return packages.toString('utf8')
}

// Whether the suite lists each of `pkgs` at `version` (a Debian version) as
// published: in a Packages file publishedPackages vouches for. One that is
// not is not shipped, so the release job runs and signs it again.
export async function check(version, { pkgs = [PACKAGE], ...options } = {}) {
  const packages = await publishedPackages(options)
  return packages !== null && pkgs.every((pkg) => listsVersion(packages, version, pkg))
}

// `--name value` pairs; a name in `many` may repeat and comes back as a list.
function flags(argv, many = []) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    if (!argv[i].startsWith('--') || argv[i + 1] === undefined) throw new Error(`bad argument: ${argv[i]}`)
    const name = argv[i].slice(2)
    if (many.includes(name)) (out[name] ??= []).push(argv[i + 1])
    else out[name] = argv[i + 1]
  }
  return out
}

// `-` is no Packages file yet: an empty one. A file that is there must list
// something, so a read that came back empty never signs an index that drops
// every version.
function readPackages(file) {
  if (file === '-') return ''
  const text = readFileSync(file, 'utf8')
  if (parsePackages(text).length === 0) throw new Error(`${file} lists no package; pass - for a suite with none yet`)
  return text
}

async function main(argv) {
  if (argv[0] === '--check' || argv[0] === '--valid') {
    const valid = argv[0] === '--valid'
    const version = valid ? null : argv[1]
    const f = flags(argv.slice(valid ? 1 : 2), ['package'])
    if (!valid && !version) {
      throw new Error(
        'usage: apt-repo.mjs --check <version> [--suite <suite>] [--package <name>]… [--base <URL> | --file <Packages>]',
      )
    }
    const suite = checkSuite(f.suite ?? STABLE)
    const pkgs = f.package ?? [PACKAGE]
    const options = { suite, ...(f.base ? { base: f.base } : {}) }
    let ok
    try {
      if (valid) ok = (await publishedPackages(options)) !== null
      else if (f.file) {
        const text = readFileSync(f.file, 'utf8')
        ok = pkgs.every((pkg) => listsVersion(text, version, pkg))
      } else ok = await check(version, { ...options, pkgs })
    } catch (e) {
      console.error(`could not ask the repository: ${e.message}`)
      process.exit(2)
    }
    if (valid) console.log(ok ? `the ${suite} index is valid` : `the ${suite} index is missing, unvouched or expired`)
    else console.log(`${pkgs.join(' and ')} ${version}: ${ok ? '' : 'not '}listed in ${suite}`)
    process.exit(ok ? 0 : 1)
  }
  if (argv[0] === 'add') {
    const f = flags(argv.slice(1), ['deb'])
    if (!f.suite || !f.deb || !f.packages || !f.out) {
      throw new Error(
        'usage: apt-repo.mjs add --suite <suite> --deb <file> [--deb <file>] --packages <file|-> --out <dir>',
      )
    }
    const { key, added, addedPackages, version } = addRelease({
      suite: f.suite,
      debs: f.deb.map((d) => resolve(d)),
      packages: readPackages(f.packages),
      out: resolve(f.out),
    })
    if (added) console.log(`Added ${addedPackages.join(' and ')} ${version}.`)
    else console.log(`${version} is listed already: its entries and .debs stay; the index is signed again.`)
    console.log(`Signed ${f.suite} with ${key}; the repository's files are in ${f.out}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `added=${added}\n`)
    return
  }
  if (argv[0] === 'promote') {
    const f = flags(argv.slice(1))
    if (!f.version || !f.from || !f.packages || !f.out) {
      throw new Error('usage: apt-repo.mjs promote --version <version> --from <Packages> --packages <file|-> --out <dir>')
    }
    const { text, added, packages } = promoteEntry({
      from: readPackages(f.from),
      into: readPackages(f.packages),
      version: f.version,
    })
    const key = writeIndex({ suite: STABLE, text, out: resolve(f.out) })
    if (added) console.log(`Promoted ${packages.join(' and ')} ${f.version} to ${STABLE}.`)
    else console.log(`${f.version} is in ${STABLE} already; the index is signed again.`)
    console.log(`Signed ${STABLE} with ${key}; the repository's files are in ${f.out}`)
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `added=${added}\n`)
    return
  }
  if (argv[0] === 'resign') {
    const f = flags(argv.slice(1))
    if (!f.suite || !f.packages || !f.out) {
      throw new Error('usage: apt-repo.mjs resign --suite <suite> --packages <file|-> --out <dir>')
    }
    const key = writeIndex({ suite: f.suite, text: readPackages(f.packages), out: resolve(f.out) })
    console.log(`Signed ${f.suite} again with ${key}; the index is in ${f.out}`)
    return
  }
  throw new Error('usage: apt-repo.mjs add … | promote … | resign … | --check <version> | --valid')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
