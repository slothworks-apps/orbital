/* global Buffer, Response */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import {
  APT_VALID_DAYS,
  addRelease,
  check,
  checkDepends,
  debVersion,
  listedPackages,
  listsVersion,
  poolFor,
  mergePackages,
  packagesPath,
  parsePackages,
  parseRelease,
  promoteEntry,
  publishedPackages,
  releaseFile,
  writeIndex,
} from './apt-repo.mjs'

const entry = (version, pkg = 'orbital') =>
  [
    `Package: ${pkg}`,
    `Version: ${version}`,
    'Architecture: amd64',
    `Filename: pool/main/o/${pkg}/${pkg}_${version}_amd64.deb`,
    'Description: Orbital server',
    ' Runs Claude Code sessions.',
    ' .',
    ' Version: 9.9.9 in a description is not a version.',
  ].join('\n')

test('reads entries, their continuation lines, and CRLF', () => {
  const text = `${entry('0.34.0')}\n\n${entry('0.35.0')}\r\n\r\n${entry('1.0.0', 'other')}\n`
  const all = parsePackages(text)
  assert.equal(all.length, 3)
  assert.equal(all[0].fields.version, '0.34.0')
  assert.match(all[0].fields.description, /\n Runs Claude Code sessions\./)
  assert.equal(all[2].fields.package, 'other')
})

test('a version is listed only for the orbital package, exactly', () => {
  const text = `${entry('0.34.0')}\n\n${entry('1.0.0', 'other')}\n`
  assert.equal(listsVersion(text, '0.34.0'), true)
  assert.equal(listsVersion(text, '0.34'), false)
  assert.equal(listsVersion(text, '1.0.0'), false)
  assert.equal(listsVersion(text, '9.9.9'), false)
  assert.equal(listsVersion('', '0.34.0'), false)
})

test('a new version is added after the ones kept', () => {
  const merged = mergePackages(`${entry('0.33.0')}\n\n${entry('0.34.0')}\n`, `${entry('0.35.0')}\n`)
  assert.equal(merged.added, true)
  assert.deepEqual(
    parsePackages(merged.text).map((e) => e.fields.version),
    ['0.33.0', '0.34.0', '0.35.0'],
  )
  assert.equal(mergePackages('', `${entry('0.35.0')}\n`).text, `${entry('0.35.0')}\n`)
})

test('a version listed already stays as it was', () => {
  const current = `${entry('0.34.0')}\n`
  const rebuilt = entry('0.34.0').replace('amd64.deb', 'amd64.deb\nSHA256: other')
  const merged = mergePackages(current, rebuilt)
  assert.equal(merged.added, false)
  assert.equal(merged.text, current)
})

test('the new entry must be one entry', () => {
  assert.throws(() => mergePackages('', ''), /one new Packages entry, got 0/)
  assert.throws(() => mergePackages('', `${entry('1')}\n\n${entry('2')}`), /got 2/)
})

test('the Release file lists each index by SHA256, by hash, valid for APT_VALID_DAYS', () => {
  const data = Buffer.from('Package: orbital\n')
  const text = releaseFile([{ name: 'main/binary-amd64/Packages', data }], new Date(Date.UTC(2026, 9, 19, 8, 0, 0)))
  assert.match(text, /^Date: Mon, 19 Oct 2026 08:00:00 UTC$/m)
  assert.equal(APT_VALID_DAYS, 90)
  assert.match(text, /^Valid-Until: Sun, 17 Jan 2027 08:00:00 UTC$/m)
  assert.match(text, /^Acquire-By-Hash: yes$/m)
  assert.match(text, /^Suite: stable$/m)
  assert.doesNotMatch(text, /^(MD5Sum|SHA1|SHA512):/m)
  const hash = createHash('sha256').update(data).digest('hex')
  assert.match(text, new RegExp(`^SHA256:\\n ${hash} +${data.length} main/binary-amd64/Packages$`, 'm'))
  // What --check reads back from it.
  const read = parseRelease(text)
  assert.equal(read.sha256.get('main/binary-amd64/Packages'), hash)
  assert.equal(read.validUntil.toISOString(), '2027-01-17T08:00:00.000Z')
})

test('a prerelease is written with ~ in the Debian version', () => {
  assert.equal(debVersion('0.35.0'), '0.35.0')
  assert.equal(debVersion('0.35.0-beta.1'), '0.35.0~beta.1')
  assert.equal(debVersion('1.0.0-rc-1'), '1.0.0~rc~1')
  assert.equal(debVersion('1.0.0-rc.1-2'), '1.0.0~rc.1~2')
})

// A repository at `base` answering, for `suite` only, Packages and an
// InRelease over `vouched`.
function repo({ packages, vouched = packages, validUntil, suite = 'stable', now = new Date(Date.UTC(2026, 9, 19)) }) {
  const data = Buffer.from(vouched ?? '')
  let release = releaseFile([{ name: 'main/binary-amd64/Packages', data }], now, { suite })
  if (validUntil) release = release.replace(/^Valid-Until: .*$/m, `Valid-Until: ${validUntil}`)
  const signed = `-----BEGIN PGP SIGNED MESSAGE-----\nHash: SHA512\n\n${release}-----BEGIN PGP SIGNATURE-----\n\nabc\n-----END PGP SIGNATURE-----\n`
  return async (url) => {
    if (url.endsWith(`/dists/${suite}/main/binary-amd64/Packages`)) {
      return packages === null ? new Response('', { status: 404 }) : new Response(packages)
    }
    if (url.endsWith(`/dists/${suite}/InRelease`)) {
      return vouched === null ? new Response('', { status: 404 }) : new Response(signed)
    }
    return new Response('', { status: 404 })
  }
}

test('--check: listed only in a Packages file the valid InRelease vouches for', async () => {
  const now = new Date(Date.UTC(2026, 9, 20))
  const listed = `${entry('0.34.0')}\n`
  assert.equal(await check('0.34.0', { fetchFn: repo({ packages: listed }), now }), true)
  assert.equal(await check('0.35.0', { fetchFn: repo({ packages: listed }), now }), false)
  // Packages uploaded, InRelease not yet: the index does not match.
  assert.equal(await check('0.34.0', { fetchFn: repo({ packages: listed, vouched: '' }), now }), false)
  // Past its Valid-Until.
  const expired = repo({ packages: listed, validUntil: 'Thu, 01 Oct 2026 00:00:00 UTC' })
  assert.equal(await check('0.34.0', { fetchFn: expired, now }), false)
  // No repository yet.
  assert.equal(await check('0.34.0', { fetchFn: repo({ packages: null, vouched: null }), now }), false)
  await assert.rejects(check('0.34.0', { fetchFn: async () => new Response('', { status: 503 }), now }), /503/)
})

test('each suite has its own index; an unknown suite is refused', async () => {
  assert.equal(packagesPath('stable'), 'dists/stable/main/binary-amd64/Packages')
  assert.equal(packagesPath('experimental'), 'dists/experimental/main/binary-amd64/Packages')
  assert.throws(() => packagesPath('beta'), /unknown suite "beta"/)
  assert.throws(() => releaseFile([], new Date(), { suite: '../stable' }), /unknown suite/)
  assert.match(releaseFile([], new Date(), { suite: 'experimental' }), /^Suite: experimental\nCodename: experimental$/m)

  const now = new Date(Date.UTC(2026, 9, 20))
  const fetchFn = repo({ packages: `${entry('0.46.0')}\n`, suite: 'experimental' })
  assert.equal(await check('0.46.0', { suite: 'experimental', fetchFn, now }), true)
  // The default suite is stable, which this repository does not have yet.
  assert.equal(await check('0.46.0', { fetchFn, now }), false)
  await assert.rejects(check('0.46.0', { suite: 'beta', fetchFn, now }), /unknown suite/)
})

test('an empty index vouched for is valid, and lists nothing', async () => {
  const now = new Date(Date.UTC(2026, 9, 20))
  const fetchFn = repo({ packages: '', suite: 'experimental' })
  assert.equal(await publishedPackages({ suite: 'experimental', fetchFn, now }), '')
  assert.equal(await check('0.46.0', { suite: 'experimental', fetchFn, now }), false)
  assert.equal(await publishedPackages({ suite: 'stable', fetchFn, now }), null)
})

test('the index is written under its suite', () => {
  const out = mkdtempSync(join(tmpdir(), 'apt-repo-test-'))
  try {
    writeIndex({ suite: 'experimental', text: `${entry('0.46.0')}\n`, out, signed: false })
    assert.deepEqual(readdirSync(join(out, 'dists')), ['experimental'])
    const release = readFileSync(join(out, 'dists/experimental/Release'), 'utf8')
    assert.match(release, /^Suite: experimental$/m)
    const packages = readFileSync(join(out, packagesPath('experimental')))
    assert.equal(parseRelease(release).sha256.get('main/binary-amd64/Packages'), createHash('sha256').update(packages).digest('hex'))
    assert.throws(() => writeIndex({ suite: 'beta', text: '', out, signed: false }), /unknown suite/)
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("promote copies experimental's entry into stable as it is", () => {
  const experimental = `${entry('0.45.0')}\n\n${entry('0.46.0').replace('Architecture', 'SHA256: abc\nArchitecture')}\n`
  const stable = `${entry('0.44.0')}\n\n${entry('0.45.0')}\n`
  const promoted = promoteEntry({ from: experimental, into: stable, version: '0.46.0' })
  assert.equal(promoted.added, true)
  const entries = parsePackages(promoted.text)
  assert.deepEqual(entries.map((e) => e.fields.version), ['0.44.0', '0.45.0', '0.46.0'])
  // Byte for byte: the same pool file, the same hashes.
  assert.equal(entries[2].raw, parsePackages(experimental)[1].raw)
  assert.equal(entries[2].fields.sha256, 'abc')

  // Into an empty stable, and again once it is there.
  assert.equal(promoteEntry({ from: experimental, into: '', version: '0.46.0' }).text, `${parsePackages(experimental)[1].raw}\n`)
  const again = promoteEntry({ from: experimental, into: promoted.text, version: '0.46.0' })
  assert.equal(again.added, false)
  assert.equal(again.text, promoted.text)
})

test('promote carries orbital-desktop with the orbital of its version, and only that version', () => {
  const experimental = [entry('0.53.0'), entry('0.54.0'), entry('0.54.0', 'orbital-desktop'), entry('0.54.0', 'other')]
    .join('\n\n')
  const promoted = promoteEntry({ from: `${experimental}\n`, into: `${entry('0.53.0')}\n`, version: '0.54.0' })
  assert.equal(promoted.added, true)
  assert.deepEqual(promoted.packages, ['orbital', 'orbital-desktop'])
  assert.deepEqual(
    parsePackages(promoted.text).map((e) => `${e.fields.package} ${e.fields.version}`),
    ['orbital 0.53.0', 'orbital 0.54.0', 'orbital-desktop 0.54.0'],
  )
  // A stable that got orbital alone (by hand) gets the desktop on the next run.
  const half = promoteEntry({ from: experimental, into: `${entry('0.54.0')}\n`, version: '0.54.0' })
  assert.deepEqual(half.packages, ['orbital-desktop'])
  assert.equal(promoteEntry({ from: experimental, into: promoted.text, version: '0.54.0' }).added, false)
  // A version released before orbital-desktop existed moves alone.
  assert.deepEqual(promoteEntry({ from: experimental, into: '', version: '0.53.0' }).packages, ['orbital'])
})

test('promote refuses a desktop without its orbital', () => {
  const experimental = `${entry('0.54.0', 'orbital-desktop')}\n`
  assert.throws(() => promoteEntry({ from: experimental, into: '', version: '0.54.0' }), /does not list orbital 0.54.0/)
})

test('an index never lists orbital-desktop without the orbital of its version', () => {
  const both = `${entry('0.54.0')}\n\n${entry('0.54.0', 'orbital-desktop')}\n`
  assert.equal(checkDepends(both), both)
  assert.equal(checkDepends(''), '')
  assert.throws(
    () => checkDepends(`${entry('0.53.0')}\n\n${entry('0.54.0', 'orbital-desktop')}\n`),
    /orbital-desktop 0.54.0 would be listed without orbital 0.54.0/,
  )
  assert.deepEqual(listedPackages(both, '0.54.0'), ['orbital', 'orbital-desktop'])
  assert.deepEqual(listedPackages(`${entry('0.54.0')}\n`, '0.54.0'), ['orbital'])
  assert.deepEqual(listedPackages(null, '0.54.0'), [])
})

test('each package has its own directory in the shared pool', () => {
  assert.equal(poolFor('orbital'), 'pool/main/o/orbital')
  assert.equal(poolFor('orbital-desktop'), 'pool/main/o/orbital-desktop')
  assert.throws(() => poolFor('../x'), /not a package name/)
})

test('--check asks for every package named', async () => {
  const now = new Date(Date.UTC(2026, 9, 20))
  const fetchFn = repo({ packages: `${entry('0.54.0')}\n`, suite: 'experimental' })
  const ask = (pkgs) => check('0.54.0', { suite: 'experimental', fetchFn, now, pkgs })
  assert.equal(await ask(['orbital']), true)
  assert.equal(await ask(['orbital', 'orbital-desktop']), false)
  const both = repo({ packages: `${entry('0.54.0')}\n\n${entry('0.54.0', 'orbital-desktop')}\n`, suite: 'experimental' })
  assert.equal(await check('0.54.0', { suite: 'experimental', fetchFn: both, now, pkgs: ['orbital', 'orbital-desktop'] }), true)
})

// A real .deb of `pkg` at `version`, made with dpkg-deb where it is installed
// (Ubuntu; Homebrew's dpkg on a Mac).
const hasDpkg = ['dpkg-deb', 'dpkg-scanpackages'].every((tool) => {
  try {
    execFileSync('which', [tool], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})
function makeDeb(dir, pkg, version) {
  const root = join(dir, `${pkg}-${version}`)
  mkdirSync(join(root, 'DEBIAN'), { recursive: true })
  const depends = pkg === 'orbital-desktop' ? `Depends: orbital (= ${version})\n` : ''
  writeFileSync(
    join(root, 'DEBIAN/control'),
    `Package: ${pkg}\nVersion: ${version}\nArchitecture: amd64\nMaintainer: Test <test@example.invalid>\n${depends}Description: test\n`,
  )
  const deb = join(dir, `${pkg}_${version}_amd64.deb`)
  execFileSync('dpkg-deb', ['--root-owner-group', '--build', root, deb], { stdio: 'ignore' })
  return deb
}

test('add puts both packages of a release in the pool and the index, and a retry adds only what is missing', { skip: !hasDpkg && 'no dpkg-deb' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'apt-repo-add-'))
  try {
    const server = makeDeb(dir, 'orbital', '0.54.0')
    const desktop = makeDeb(dir, 'orbital-desktop', '0.54.0')
    const out = join(dir, 'out')
    // Given desktop first: the index still lists orbital first.
    const first = addRelease({ suite: 'experimental', debs: [desktop, server], packages: `${entry('0.53.0')}\n`, out, signed: false })
    assert.equal(first.added, true)
    assert.deepEqual(first.addedPackages, ['orbital', 'orbital-desktop'])
    assert.deepEqual(
      parsePackages(first.packages).map((e) => `${e.fields.package} ${e.fields.version} ${e.fields.filename}`),
      [
        'orbital 0.53.0 pool/main/o/orbital/orbital_0.53.0_amd64.deb',
        'orbital 0.54.0 pool/main/o/orbital/orbital_0.54.0_amd64.deb',
        'orbital-desktop 0.54.0 pool/main/o/orbital-desktop/orbital-desktop_0.54.0_amd64.deb',
      ],
    )
    assert.deepEqual(readdirSync(join(out, 'pool/main/o')).sort(), ['orbital', 'orbital-desktop'])
    assert.equal(readFileSync(join(out, packagesPath('experimental')), 'utf8'), first.packages)

    // The upload stopped after orbital alone reached the index: the retry
    // keeps its entry and copies only the desktop's .deb.
    const out2 = join(dir, 'out2')
    const half = parsePackages(first.packages).filter((e) => e.fields.package === 'orbital').map((e) => e.raw).join('\n\n')
    const retry = addRelease({ suite: 'experimental', debs: [server, desktop], packages: `${half}\n`, out: out2, signed: false })
    assert.deepEqual(retry.addedPackages, ['orbital-desktop'])
    assert.deepEqual(readdirSync(join(out2, 'pool/main/o')), ['orbital-desktop'])

    // Everything listed: nothing added, the index signed again.
    const again = addRelease({ suite: 'experimental', debs: [server, desktop], packages: first.packages, out: join(dir, 'out3'), signed: false })
    assert.equal(again.added, false)
    assert.equal(again.packages, first.packages)

    // The desktop alone, into a suite without its orbital, is refused.
    assert.throws(
      () => addRelease({ suite: 'experimental', debs: [desktop], packages: '', out: join(dir, 'out4'), signed: false }),
      /would be listed without orbital 0.54.0/,
    )
    const older = makeDeb(dir, 'orbital', '0.53.9')
    assert.throws(
      () => addRelease({ suite: 'experimental', debs: [older, desktop], packages: '', out: join(dir, 'out5'), signed: false }),
      /carry one version/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a prerelease pair is added, asked for and promoted by its Debian version', { skip: !hasDpkg && 'no dpkg-deb' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'apt-repo-pre-'))
  try {
    const version = debVersion('0.55.0-beta.1')
    const debs = [makeDeb(dir, 'orbital', version), makeDeb(dir, 'orbital-desktop', version)]
    // The name the release's artifact glob matches.
    assert.match(basename(debs[1]), /^orbital-desktop_.*_amd64\.deb$/)
    const added = addRelease({ suite: 'experimental', debs, packages: `${entry('0.54.0')}\n`, out: join(dir, 'out'), signed: false })
    assert.deepEqual(added.addedPackages, ['orbital', 'orbital-desktop'])
    assert.equal(added.version, '0.55.0~beta.1')
    assert.deepEqual(listedPackages(added.packages, '0.55.0~beta.1'), ['orbital', 'orbital-desktop'])
    assert.deepEqual(listedPackages(added.packages, '0.55.0-beta.1'), [])

    const now = new Date(Date.UTC(2026, 9, 20))
    const fetchFn = repo({ packages: added.packages, suite: 'experimental' })
    assert.equal(await check(version, { suite: 'experimental', fetchFn, now, pkgs: ['orbital', 'orbital-desktop'] }), true)

    const promoted = promoteEntry({ from: added.packages, into: `${entry('0.54.0')}\n`, version })
    assert.deepEqual(promoted.packages, ['orbital', 'orbital-desktop'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('promote refuses a version experimental does not list', () => {
  const experimental = `${entry('0.45.0')}\n\n${entry('0.46.0', 'other')}\n`
  assert.throws(() => promoteEntry({ from: experimental, into: '', version: '0.46.0' }), /does not list orbital 0.46.0/)
  assert.throws(() => promoteEntry({ from: '', into: '', version: '0.46.0' }), /nothing to promote/)
})
