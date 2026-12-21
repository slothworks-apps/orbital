#!/usr/bin/env node
// Decides what `.github/workflows/release.yml` ships: each app whose version
// is not yet where it ships to (ADR a-version-ships-once-from-one-workflow,
// spec 2026-10-08-builds-for-testers-design → "The release workflow").
//
//   node scripts/release-plan.mjs              the plan, also into $GITHUB_OUTPUT
//   node scripts/release-plan.mjs notes <ver> [changelog]
//                                              that version's section of the
//                                              changelog (desktop/CHANGELOG.md
//                                              unless named), or nothing
//   node scripts/release-plan.mjs win-check <ver> [--file <latest.yml>]
//                                              whether the Windows feed
//                                              (WIN_FEED, or that file) names
//                                              <ver>: exit 0 yes, 1 no, 2 the
//                                              feed could not be asked
//   node scripts/release-plan.mjs win-installer <latest.yml> <dir>
//                                              the installer in <dir> whose
//                                              SHA-512 latest.yml gives, and
//                                              the name the feed serves it
//                                              under: `<file>\t<name>`
//
// "Shipped" means in the experimental channel, where every release lands
// first (spec 2026-11-02-experimental-release-channel-design → Releasing;
// .github/workflows/promote.yml moves it to stable). The desktop app has
// shipped when its GitHub Release `v<version>` is published, as a prerelease
// or not (a draft is a release whose upload did not finish), the Linux
// package (the desktop's version, spec 2026-10-19-headless-server-design →
// The package) when the apt repository's `experimental` suite lists it, the
// Windows installer (the desktop's version too, spec
// 2026-12-12-windows-and-linux-desktop-design → Release) when the feed's
// latest.yml names it, the relay when its image is in GHCR, the phone's app version when Beam has its
// bundle, in any channel (spec 2026-10-09-phone-ota-updates-design →
// Releasing), the phone's native
// version on iOS and on Android each when the tag its store job writes once
// that store has the build exists. A lookup that fails for any other reason than "not there" stops the
// run: read as "not shipped", an outage of GitHub or Beam would ship a version
// again. The apt repository and the Windows feed are the exceptions: a failed
// lookup reads as not shipped, because shipping again is harmless —
// scripts/apt-repo.mjs keeps a listed version's entry and .deb, and only
// signs the index again; release.yml's win-publish reads the bucket's own
// latest.yml first and uploads nothing when it names the version.
//
// Everything above the CLI is pure and takes the lookups as arguments, so
// scripts/release-plan.test.mjs runs without gh, git, docker or Beam.
/* global AbortSignal, URL, console, process, fetch */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APT_URL, EXPERIMENTAL, check as aptLists, debVersion } from './apt-repo.mjs'
import { BEAM_CONFIG, bundleExists, readBeam } from './beam.mjs'

export const DESKTOP_PACKAGE = 'desktop/package.json'
export const RELAY_PACKAGE = 'relay/package.json'
export const MOBILE_PACKAGE = 'mobile/package.json'
export const GRADLE = 'mobile/android/app/build.gradle'
export const CHANGELOG = 'desktop/CHANGELOG.md'
export const RELAY_IMAGE = 'orbital-relay'
// The Windows update feed, electron-updater's `generic` provider: a prefix in
// the apt repository's bucket (spec 2026-12-12-windows-and-linux-desktop-design
// → Updates).
export const WIN_FEED = `${APT_URL}/win/`

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/

function checked(version, where) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new Error(
      `${where}: ${version === undefined ? 'no version' : `"${version}" is not a version`}`,
    )
  }
  return version
}

export function packageVersion(json, file) {
  let parsed
  try {
    parsed = JSON.parse(json)
  } catch (e) {
    throw new Error(`${file}: not JSON (${e.message})`, { cause: e })
  }
  return checked(parsed?.version, `${file} version`)
}

// The same line check-versions.mjs and ios-release.sh read.
export function phoneVersion(gradle) {
  const name = /^\s*versionName "([^"]*)"\s*$/m.exec(gradle)?.[1]
  return checked(name, `${GRADLE} versionName`)
}

// The phone's native version is one `versionName` that ships to two stores,
// each tracked on its own.
export function readVersions(read) {
  const native = phoneVersion(read(GRADLE))
  const mac = packageVersion(read(DESKTOP_PACKAGE), DESKTOP_PACKAGE)
  return {
    mac,
    // The same server as the DMG, so the same version, as Debian writes it.
    deb: debVersion(mac),
    win: mac,
    ota: packageVersion(read(MOBILE_PACKAGE), MOBILE_PACKAGE),
    ios: native,
    android: native,
    relay: packageVersion(read(RELAY_PACKAGE), RELAY_PACKAGE),
  }
}

// What each version is looked up as: the GitHub Release (and its tag, which
// electron-updater expects as `v<version>`), the bundle version on Beam, the
// git tag release.yml pushes for the phone's native build once a store has
// it — one per store, so a platform that failed is retried without the
// other — the image reference. GHCR names are lowercase.
export function names(versions, owner) {
  if (!owner)
    throw new Error('no repository owner (GITHUB_REPOSITORY_OWNER) to name the relay image by')
  return {
    mac: `v${versions.mac}`,
    deb: `orbital=${versions.deb}`,
    win: `${WIN_FEED}latest.yml`,
    ota: versions.ota,
    ios: `mobile-ios-v${versions.ios}`,
    android: `mobile-android-v${versions.android}`,
    relay: `ghcr.io/${owner.toLowerCase()}/${RELAY_IMAGE}:${versions.relay}`,
  }
}

// Apps that do not ship even with a new version, and why: `<app>: '<reason>'`.
// Empty now; the phone waited here for over-the-air updates (roadmap Phase 3).
export const HELD = {}

// `lookups` answer true when the name is there, false when it is not, and
// throw for anything else. A throw fails the plan — except Beam's: an outage
// of Beam must not hold back the desktop app, the relay or the store builds,
// so the phone app alone is planned as `error`, which the `ota` job turns
// into a visible failure. It is never read as "not shipped".
export async function plan({ read, owner, lookups, held = HELD }) {
  const versions = readVersions(read)
  const asked = names(versions, owner)
  const [mac, deb, win, ota, ios, android, relay] = await Promise.all([
    lookups.release(asked.mac),
    lookups.apt(versions.deb).catch(() => false),
    lookups.win(versions.win).catch(() => false),
    lookups.bundle(asked.ota).then(
      (answer) => answer,
      (error) => ({ error }),
    ),
    lookups.tag(asked.ios),
    lookups.tag(asked.android),
    lookups.image(asked.relay),
  ])
  const errors = {}
  if (ota && typeof ota === 'object' && 'error' in ota) {
    errors.ota = ota.error instanceof Error ? ota.error.message : String(ota.error)
  }
  const shipped = { mac, deb, win, ios, android, relay, ...(errors.ota ? {} : { ota }) }
  for (const [app, answer] of Object.entries(shipped)) {
    if (typeof answer !== 'boolean')
      throw new Error(`the ${app} lookup answered ${String(answer)}, not true or false`)
  }
  const ship = {
    mac: !mac,
    deb: !deb,
    win: !win,
    ota: errors.ota ? 'error' : !ota,
    ios: !ios,
    android: !android,
    relay: !relay,
  }
  for (const app of Object.keys(held)) ship[app] = false
  return { versions, names: asked, ship, held, errors }
}

// What the desktop's builds (the Mac's DMG, the Linux packages, the Windows
// installer) are made from, so every one of them is the same commit. When the
// Mac ships in this run, its Release does not exist yet: the commit the run
// was started on, which the Release's tag will point to. When the Mac has
// shipped, the tag `v<version>`: a later push to main that did not bump the
// version retries a failed Linux or Windows build from the DMG's commit, not
// from a newer one.
export function desktopRef(result, sha) {
  if (!result.ship.mac) return result.names.mac
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) {
    throw new Error(`the Mac ships in this run, so the builds need its commit (GITHUB_SHA), not "${sha}"`)
  }
  return sha
}

export function outputs(result, sha) {
  return [
    `desktop-ref=${desktopRef(result, sha)}`,
    `mac=${result.ship.mac}`,
    `deb=${result.ship.deb}`,
    `win=${result.ship.win}`,
    `ota=${result.ship.ota}`,
    `ios=${result.ship.ios}`,
    `android=${result.ship.android}`,
    `relay=${result.ship.relay}`,
    `mac-version=${result.versions.mac}`,
    `deb-version=${result.versions.deb}`,
    `win-version=${result.versions.win}`,
    `ota-version=${result.versions.ota}`,
    `ios-version=${result.versions.ios}`,
    `android-version=${result.versions.android}`,
    `relay-version=${result.versions.relay}`,
  ].join('\n')
}

export function summary(result) {
  const line = (app, label) =>
    `${label.padEnd(15)}${result.versions[app].padEnd(10)}${result.held?.[app] ? 'held' : result.ship[app] === 'error' ? 'error' : result.ship[app] ? 'ship' : 'shipped'}  (${result.held?.[app] ?? result.errors?.[app] ?? result.names[app]})`
  return [
    line('mac', 'desktop'),
    line('deb', 'Linux package'),
    line('win', 'Windows'),
    line('ota', 'phone app'),
    line('ios', 'iOS shell'),
    line('android', 'Android shell'),
    line('relay', 'relay'),
  ].join('\n')
}

// The body under `## [<version>]` up to the next `## ` heading, trimmed;
// null when the changelog has no such section or it is empty.
export function changelogSection(changelog, version) {
  const lines = changelog.split(/\r?\n/)
  const heading = `## [${version}]`
  const start = lines.findIndex((l) => l === heading || l.startsWith(`${heading} `))
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^##\s/.test(l))
  const body = (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
  return body === '' ? null : body
}

// electron-builder's latest.yml, read for the three top-level fields the
// release needs; a line-wise read, so no YAML parser is installed for it:
//   version: 0.53.1
//   files:
//     - url: Orbital-Setup-0.53.1.exe
//       sha512: <base64>
//       size: 123
//   path: Orbital-Setup-0.53.1.exe
//   sha512: <base64>
export function readFeed(yml) {
  const top = {}
  const urls = []
  for (const line of String(yml).replace(/\r\n/g, '\n').split('\n')) {
    const field = /^([A-Za-z0-9]+):\s*(.*?)\s*$/.exec(line)
    if (field) top[field[1]] = field[2].replace(/^(['"])(.*)\1$/, '$2')
    const url = /^\s+-?\s*url:\s*(.*?)\s*$/.exec(line)
    if (url) urls.push(url[1].replace(/^(['"])(.*)\1$/, '$2'))
  }
  return { version: top.version || null, path: top.path || null, sha512: top.sha512 || null, urls }
}

/** Whether a latest.yml names `version`. */
export function feedNames(yml, version) {
  return readFeed(yml).version === version
}

// The name the feed serves the installer under: the one .exe latest.yml
// lists. It can differ from the file electron-builder wrote (a product name
// with a space is written with a dash in the feed), so the upload names it
// after the feed, and the blockmap electron-updater fetches as `<name>.blockmap`.
export function feedInstaller(yml) {
  const feed = readFeed(yml)
  const exes = [...new Set([...feed.urls, ...(feed.path ? [feed.path] : [])])].filter((u) => /\.exe$/i.test(u))
  if (exes.length !== 1) throw new Error(`latest.yml should list one installer, lists ${exes.length}`)
  if (!/^[A-Za-z0-9._-]+$/.test(exes[0])) throw new Error(`"${exes[0]}" is not a plain file name`)
  if (!feed.sha512) throw new Error('latest.yml gives no sha512')
  return { name: exes[0], sha512: feed.sha512, version: feed.version }
}

/** The file in `files` ({ path, data }) whose SHA-512, base64 as latest.yml writes it, is `sha512`. */
export function matchInstaller(files, sha512) {
  const found = files.filter((f) => createHash('sha512').update(f.data).digest('base64') === sha512)
  if (found.length !== 1) throw new Error(`${found.length} files match latest.yml's sha512, not one`)
  return found[0].path
}

// The feed's latest.yml, or null when there is none yet.
export async function servedFeed({ base = WIN_FEED, fetchFn = fetch } = {}) {
  const url = `${base}latest.yml`
  const res = await fetchFn(url, { signal: AbortSignal.timeout(20_000), cache: 'no-store' })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`${url}: ${res.status} ${res.statusText}`)
  return res.text()
}

// The real lookups. `notThere` is the one answer that means "not shipped";
// every other failure, a missing binary included, is thrown. promote.mjs
// runs gh through it too.
export function run(command, args, notThere = () => false) {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (!error) return resolve({ found: true, stdout })
      if (notThere(error, stderr)) return resolve({ found: false, stdout })
      const said = (stderr || error.message).trim()
      reject(new Error(`${command} ${args.join(' ')} failed: ${said}`))
    })
  })
}

export const realLookups = {
  // The experimental suite's Packages file and its InRelease, over HTTPS
  // (scripts/apt-repo.mjs): every release lands there first.
  apt: (version) => aptLists(version, { suite: EXPERIMENTAL }),
  // The Windows feed's latest.yml through apt.slothworks.io: the version the
  // installed Windows apps are offered.
  async win(version) {
    const yml = await servedFeed()
    return yml !== null && feedNames(yml, version)
  },
  // Beam's version lookup, behind the app's upload key (scripts/beam.mjs).
  async bundle(version) {
    const beam = readBeam(readFileSync(new URL(`../${BEAM_CONFIG}`, import.meta.url), 'utf8'))
    return bundleExists({ beam, uploadKey: process.env.BEAM_UPLOAD_KEY, version, fetch })
  },
  async release(tag) {
    const { found, stdout } = await run(
      'gh',
      ['release', 'view', tag, '--json', 'isDraft', '--jq', '.isDraft'],
      (_e, err) => /release not found/i.test(err),
    )
    return found && stdout.trim() === 'false'
  },
  async tag(name) {
    // --exit-code: 2 when no ref matched, anything else is a real failure.
    const { found } = await run(
      'git',
      ['ls-remote', '--exit-code', '--tags', 'origin', `refs/tags/${name}`],
      (e) => e.code === 2,
    )
    return found
  },
  async image(ref) {
    const { found } = await run('docker', ['manifest', 'inspect', ref], (_e, err) =>
      /manifest unknown/i.test(err),
    )
    return found
  },
}

async function main(argv) {
  const root = new URL('../', import.meta.url)
  const read = (path) => readFileSync(new URL(path, root), 'utf8')

  if (argv[0] === 'notes') {
    if (!argv[1]) throw new Error('usage: release-plan.mjs notes <version> [changelog]')
    const notes = changelogSection(read(argv[2] ?? CHANGELOG), argv[1])
    if (notes) process.stdout.write(`${notes}\n`)
    return
  }

  if (argv[0] === 'win-check') {
    const version = argv[1]
    if (!version || (argv[2] !== undefined && (argv[2] !== '--file' || !argv[3]))) {
      throw new Error('usage: release-plan.mjs win-check <version> [--file <latest.yml>]')
    }
    let yml
    try {
      yml = argv[3] ? readFileSync(argv[3], 'utf8') : await servedFeed()
    } catch (e) {
      console.error(`could not read the feed: ${e.message}`)
      process.exit(2)
    }
    const ok = yml !== null && feedNames(yml, version)
    console.log(`${argv[3] ?? `${WIN_FEED}latest.yml`} ${ok ? 'names' : 'does not name'} ${version}`)
    process.exit(ok ? 0 : 1)
  }

  if (argv[0] === 'win-installer') {
    if (!argv[1] || !argv[2]) throw new Error('usage: release-plan.mjs win-installer <latest.yml> <dir>')
    const { name, sha512 } = feedInstaller(readFileSync(argv[1], 'utf8'))
    const files = readdirSync(argv[2])
      .filter((f) => /\.exe$/i.test(f))
      .map((f) => ({ path: join(argv[2], f), data: readFileSync(join(argv[2], f)) }))
    process.stdout.write(`${matchInstaller(files, sha512)}\t${name}\n`)
    return
  }

  const result = await plan({
    read,
    owner: process.env.GITHUB_REPOSITORY_OWNER,
    lookups: realLookups,
  })
  console.log(summary(result))
  if (process.env.GITHUB_OUTPUT) {
    const sha = process.env.GITHUB_SHA
    console.log(`desktop builds from ${desktopRef(result, sha)}`)
    appendFileSync(process.env.GITHUB_OUTPUT, `${outputs(result, sha)}\n`)
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message)
    process.exit(1)
  })
}
