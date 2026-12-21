/* global Buffer, Response */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  DESKTOP_PACKAGE,
  GRADLE,
  HELD,
  MOBILE_PACKAGE,
  RELAY_PACKAGE,
  changelogSection,
  desktopRef,
  feedInstaller,
  feedNames,
  matchInstaller,
  names,
  servedFeed,
  outputs,
  phoneVersion,
  plan,
  readVersions,
  summary,
} from './release-plan.mjs'

// The commit a run was started on (GITHUB_SHA).
const SHA = '0123456789abcdef0123456789abcdef01234567'

const gradle = (line) =>
  `android {\n    defaultConfig {\n        versionCode 11\n${line}\n    }\n}\n`

const files = (overrides = {}) => {
  const all = {
    [DESKTOP_PACKAGE]: JSON.stringify({ name: '@orbital/desktop', version: '0.25.0' }),
    [RELAY_PACKAGE]: JSON.stringify({ name: '@orbital/relay', version: '0.4.0' }),
    [MOBILE_PACKAGE]: JSON.stringify({ name: '@orbital/mobile', version: '0.7.2' }),
    [GRADLE]: gradle('        versionName "0.7.0"'),
    ...overrides,
  }
  return (path) => {
    if (!(path in all)) throw new Error(`unexpected read of ${path}`)
    return all[path]
  }
}

const lookups = (answers) => {
  const asked = []
  const answer = (kind) => async (name) => {
    asked.push([kind, name])
    // An answer can differ per name: `{ [name]: answer }`.
    const a =
      answers[kind] && typeof answers[kind] === 'object' && !(answers[kind] instanceof Error)
        ? answers[kind][name]
        : answers[kind]
    if (a instanceof Error) throw a
    return a
  }
  return {
    asked,
    lookups: {
      release: answer('release'),
      apt: answer('apt'),
      win: answer('win'),
      bundle: answer('bundle'),
      tag: answer('tag'),
      image: answer('image'),
    },
  }
}

test('reads the versions, the native one for both stores', () => {
  assert.deepEqual(readVersions(files()), {
    mac: '0.25.0',
    deb: '0.25.0',
    win: '0.25.0',
    ota: '0.7.2',
    ios: '0.7.0',
    android: '0.7.0',
    relay: '0.4.0',
  })
})

test('a missing or malformed versionName fails', () => {
  assert.throws(() => phoneVersion(gradle('        versionCode 12')), /versionName.*no version/)
  assert.throws(
    () => phoneVersion(gradle('        versionName "seven"')),
    /"seven" is not a version/,
  )
  assert.throws(() => phoneVersion(gradle('        versionName ""')), /"" is not a version/)
  // A commented-out line is not the version.
  assert.throws(() => phoneVersion(gradle('        // versionName "0.7.0"')), /no version/)
})

test('a package without a usable version fails', () => {
  assert.throws(
    () => readVersions(files({ [RELAY_PACKAGE]: '{"name":"x"}' })),
    /relay\/package.json version: no version/,
  )
  assert.throws(
    () => readVersions(files({ [DESKTOP_PACKAGE]: '{"version":"1.2"}' })),
    /"1.2" is not a version/,
  )
  assert.throws(
    () => readVersions(files({ [DESKTOP_PACKAGE]: '{' })),
    /desktop\/package.json: not JSON/,
  )
})

test('names what it asks about, the image owner lowercased', () => {
  const versions = { mac: '0.25.0', deb: '0.25.0', win: '0.25.0', ota: '0.7.2', ios: '0.7.0', android: '0.7.0', relay: '0.4.0' }
  assert.deepEqual(names(versions, 'SlothWorks-Apps'), {
    mac: 'v0.25.0',
    deb: 'orbital=0.25.0',
    win: 'https://apt.slothworks.io/win/latest.yml',
    ota: '0.7.2',
    ios: 'mobile-ios-v0.7.0',
    android: 'mobile-android-v0.7.0',
    relay: 'ghcr.io/slothworks-apps/orbital-relay:0.4.0',
  })
  assert.throws(
    () => names(versions, undefined),
    /GITHUB_REPOSITORY_OWNER/,
  )
})

test('ships what is missing and skips what is there', async () => {
  const { asked, lookups: l } = lookups({ release: false, apt: false, win: false, bundle: false, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'slothworks-apps', lookups: l, held: {} })
  assert.deepEqual(result.ship, { mac: true, deb: true, win: true, ota: true, ios: false, android: false, relay: false })
  assert.deepEqual(asked.sort(), [
    ['apt', '0.25.0'],
    ['bundle', '0.7.2'],
    ['image', 'ghcr.io/slothworks-apps/orbital-relay:0.4.0'],
    ['release', 'v0.25.0'],
    ['tag', 'mobile-android-v0.7.0'],
    ['tag', 'mobile-ios-v0.7.0'],
    ['win', '0.25.0'],
  ])
  assert.equal(
    outputs(result, SHA),
    [
      `desktop-ref=${SHA}`,
      'mac=true',
      'deb=true',
      'win=true',
      'ota=true',
      'ios=false',
      'android=false',
      'relay=false',
      'mac-version=0.25.0',
      'deb-version=0.25.0',
      'win-version=0.25.0',
      'ota-version=0.7.2',
      'ios-version=0.7.0',
      'android-version=0.7.0',
      'relay-version=0.4.0',
    ].join('\n'),
  )
})

test('the phone app and its shell ship apart', async () => {
  const { lookups: l } = lookups({ release: true, apt: true, win: true, bundle: true, tag: false, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l, held: {} })
  assert.deepEqual(result.ship, { mac: false, deb: false, win: false, ota: false, ios: true, android: true, relay: false })
  assert.match(summary(result), /phone app\s+0\.7\.2\s+shipped\s+\(0\.7\.2\)/)
  assert.match(summary(result), /iOS shell\s+0\.7\.0\s+ship\s+\(mobile-ios-v0\.7\.0\)/)
  assert.match(summary(result), /Android shell\s+0\.7\.0\s+ship\s+\(mobile-android-v0\.7\.0\)/)
})

test('a store that has the build is not shipped to again while the other is retried', async () => {
  // The first phone release: Play took the build, the iOS export failed.
  const { lookups: l } = lookups({
    release: true,
    apt: true,
    win: true,
    bundle: true,
    tag: { 'mobile-ios-v0.7.0': false, 'mobile-android-v0.7.0': true },
    image: true,
  })
  const result = await plan({ read: files(), owner: 'o', lookups: l, held: {} })
  assert.deepEqual(result.ship, { mac: false, deb: false, win: false, ota: false, ios: true, android: false, relay: false })
  assert.match(outputs(result), /^ios=true$/m)
  assert.match(outputs(result), /^android=false$/m)
  assert.match(summary(result), /Android shell\s+0\.7\.0\s+shipped/)
})

test('a held app does not ship even with a new version', async () => {
  const { lookups: l } = lookups({ release: false, apt: false, win: false, bundle: false, tag: false, image: false })
  const result = await plan({ read: files(), owner: 'o', lookups: l, held: { ios: 'not yet' } })
  assert.deepEqual(result.ship, { mac: true, deb: true, win: true, ota: true, ios: false, android: true, relay: true })
  assert.match(summary(result), /iOS shell\s+0\.7\.0\s+held\s+\(not yet\)/)
})

test('nothing is held now that the phone updates over the air', () => {
  assert.deepEqual(HELD, {})
})

test('ships nothing when everything is there', async () => {
  const { lookups: l } = lookups({ release: true, apt: true, win: true, bundle: true, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l })
  assert.deepEqual(result.ship, { mac: false, deb: false, win: false, ota: false, ios: false, android: false, relay: false })
})

test('the Linux package carries the desktop version and ships until the repository lists it', async () => {
  const { lookups: l } = lookups({ release: true, apt: false, win: false, bundle: true, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l })
  assert.deepEqual(result.ship, { mac: false, deb: true, win: true, ota: false, ios: false, android: false, relay: false })
  assert.match(summary(result), /Linux package\s+0\.25\.0\s+ship\s+\(orbital=0\.25\.0\)/)
})

test('a repository that cannot be asked reads as not shipped, and stops nothing else', async () => {
  const { lookups: l } = lookups({ release: true, apt: new Error('fetch failed'), win: new Error('fetch failed'), bundle: true, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l })
  assert.deepEqual(result.ship, { mac: false, deb: true, win: true, ota: false, ios: false, android: false, relay: false })
})

test('a lookup that errors fails the plan instead of reading as not shipped', async () => {
  const { lookups: l } = lookups({ release: new Error('gh: HTTP 502'), apt: false, win: false, bundle: false, tag: false, image: true })
  await assert.rejects(plan({ read: files(), owner: 'o', lookups: l }), /HTTP 502/)
})

test('a lookup that answers something other than a boolean fails the plan', async () => {
  const { lookups: l } = lookups({ release: false, apt: false, win: false, bundle: false, tag: undefined, image: true })
  await assert.rejects(
    plan({ read: files(), owner: 'o', lookups: l }),
    /ios lookup answered undefined/,
  )
})

const changelog = `# Changelog

## [Unreleased]

## [0.25.0] — 2026-10-09

### Added

- The app updates itself.

## [0.24.0] — 2026-10-08

- Older.

[0.24.0]: https://example.com
`

test('takes one version section out of the changelog', () => {
  assert.equal(changelogSection(changelog, '0.25.0'), '### Added\n\n- The app updates itself.')
  assert.equal(changelogSection(changelog, '0.24.0'), '- Older.\n\n[0.24.0]: https://example.com')
})

test('no section, or an empty one, is no notes', () => {
  assert.equal(changelogSection(changelog, '0.26.0'), null)
  assert.equal(changelogSection(changelog, 'Unreleased'), null)
  // A prefix of a version is not that version.
  assert.equal(changelogSection(changelog, '0.2'), null)
})

test("Beam not answering stops only the phone app, as an error, never as not shipped", async () => {
  const { lookups: l } = lookups({ release: false, apt: false, win: false, bundle: new Error('Beam answered 503'), tag: false, image: false })
  const result = await plan({ read: files(), owner: 'o', lookups: l, held: {} })
  assert.deepEqual(result.ship, { mac: true, deb: true, win: true, ota: 'error', ios: true, android: true, relay: true })
  assert.match(outputs(result, SHA), /^ota=error$/m)
  assert.match(summary(result), /phone app\s+0\.7\.2\s+error\s+\(Beam answered 503\)/)
})

test('a prerelease desktop version is asked of the repository as Debian writes it', async () => {
  const { asked, lookups: l } = lookups({ release: true, apt: false, win: false, bundle: true, tag: true, image: true })
  const read = files({ [DESKTOP_PACKAGE]: JSON.stringify({ version: '0.35.0-beta.1' }) })
  const result = await plan({ read, owner: 'o', lookups: l })
  assert.equal(result.versions.deb, '0.35.0~beta.1')
  assert.deepEqual(asked.find(([kind]) => kind === 'apt'), ['apt', '0.35.0~beta.1'])
  // The Windows feed names the version as electron-builder writes it.
  assert.deepEqual(asked.find(([kind]) => kind === 'win'), ['win', '0.35.0-beta.1'])
})

test('Windows ships apart from the Mac and the Linux package, until its feed names the version', async () => {
  const { lookups: l } = lookups({ release: true, apt: true, win: false, bundle: true, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l })
  assert.deepEqual(result.ship, { mac: false, deb: false, win: true, ota: false, ios: false, android: false, relay: false })
  assert.match(outputs(result), /^win=true$/m)
  assert.match(outputs(result), /^win-version=0\.25\.0$/m)
  assert.match(summary(result), /Windows\s+0\.25\.0\s+ship\s+\(https:\/\/apt\.slothworks\.io\/win\/latest\.yml\)/)
})

test("the desktop's builds come from this run's commit while the Mac ships, from its tag once it has", async () => {
  // The Mac builds in this run: its Release and tag do not exist yet.
  const fresh = await plan({ read: files(), owner: 'o', lookups: lookups({ release: false, apt: false, win: false, bundle: true, tag: true, image: true }).lookups })
  assert.equal(desktopRef(fresh, SHA), SHA)
  assert.throws(() => desktopRef(fresh, undefined), /need its commit \(GITHUB_SHA\)/)
  assert.throws(() => outputs(fresh, 'main'), /not "main"/)

  // The DMG shipped and the Linux build failed: a later run, from whatever
  // main is now, builds the packages from the DMG's tag.
  const retry = await plan({ read: files(), owner: 'o', lookups: lookups({ release: true, apt: false, win: false, bundle: true, tag: true, image: true }).lookups })
  assert.equal(desktopRef(retry, SHA), 'v0.25.0')
  assert.equal(desktopRef(retry, undefined), 'v0.25.0')
  assert.match(outputs(retry), /^desktop-ref=v0\.25\.0$/m)
  const pre = await plan({
    read: files({ [DESKTOP_PACKAGE]: JSON.stringify({ version: '0.35.0-beta.1' }) }),
    owner: 'o',
    lookups: lookups({ release: true, apt: false, win: true, bundle: true, tag: true, image: true }).lookups,
  })
  assert.equal(desktopRef(pre, SHA), 'v0.35.0-beta.1')
})

test('a Windows feed that cannot be asked reads as not shipped, and stops nothing else', async () => {
  const { lookups: l } = lookups({ release: true, apt: true, win: new Error('fetch failed'), bundle: true, tag: true, image: true })
  const result = await plan({ read: files(), owner: 'o', lookups: l })
  assert.deepEqual(result.ship, { mac: false, deb: false, win: true, ota: false, ios: false, android: false, relay: false })
})

const feed = (version, name = 'Orbital-Setup-0.25.0.exe', sha512 = 'c2hh') =>
  [
    `version: ${version}`,
    'files:',
    `  - url: ${name}`,
    `    sha512: ${sha512}`,
    '    size: 123456',
    `path: ${name}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-12T10:00:00.000Z'",
    '',
  ].join('\n')

test('the feed names a version only exactly, quoted or not', () => {
  assert.equal(feedNames(feed('0.25.0'), '0.25.0'), true)
  assert.equal(feedNames(feed("'0.25.0'"), '0.25.0'), true)
  assert.equal(feedNames(feed('0.25.0').replace(/\n/g, '\r\n'), '0.25.0'), true)
  assert.equal(feedNames(feed('0.25.1'), '0.25.0'), false)
  assert.equal(feedNames(feed('0.25.0-beta.1'), '0.25.0'), false)
  // A version under another field is not the feed's.
  assert.equal(feedNames(`files:\n  - version: 0.25.0\n`, '0.25.0'), false)
  assert.equal(feedNames('', '0.25.0'), false)
})

test("the installer is served under the feed's name, matched to its file by SHA-512", () => {
  const data = Buffer.from('an installer')
  const sha512 = createHash('sha512').update(data).digest('base64')
  const yml = feed('0.25.0', 'Orbital-Setup-0.25.0.exe', sha512)
  assert.deepEqual(feedInstaller(yml), { name: 'Orbital-Setup-0.25.0.exe', sha512, version: '0.25.0' })
  // electron-builder's own file name has a space; the feed's has a dash.
  const files = [
    { path: 'release/Orbital Setup 0.25.0.exe', data },
    { path: 'release/Orbital Setup 0.25.0.exe__uninstaller.exe', data: Buffer.from('other') },
  ]
  assert.equal(matchInstaller(files, sha512), 'release/Orbital Setup 0.25.0.exe')
  assert.throws(() => matchInstaller(files.slice(1), sha512), /0 files match/)

  assert.throws(() => feedInstaller(feed('0.25.0', 'a b.exe')), /not a plain file name/)
  assert.throws(() => feedInstaller(feed('0.25.0', '../x.exe')), /not a plain file name/)
  assert.throws(() => feedInstaller(feed('0.25.0', 'x.zip')), /one installer, lists 0/)
  assert.throws(
    () => feedInstaller(`${feed('0.25.0', 'a.exe')}files:\n  - url: b.exe\n`),
    /one installer, lists 2/,
  )
  assert.throws(() => feedInstaller('version: 0.25.0\npath: a.exe\n'), /no sha512/)
})

test('the served feed: its text, null when there is none yet, a throw for anything else', async () => {
  const at = (status, body = '') => async () => new Response(body, { status })
  assert.equal(await servedFeed({ fetchFn: at(200, feed('0.25.0')) }), feed('0.25.0'))
  assert.equal(await servedFeed({ fetchFn: at(404) }), null)
  await assert.rejects(servedFeed({ fetchFn: at(502) }), /502/)
})
