#!/usr/bin/env node
// Gathers finished pull requests into one release branch, so a batch of PRs
// ships with one version bump (spec 2026-12-03-release-branch-harness-design).
// The "Release" harness template drives it step by step; each subcommand is
// one step and prints what it did.
//
//   collect <ranges...>          the PRs in the ranges (`150-157`, `160,162`)
//                                and the open Dependabot PRs on main, each
//                                with why it cannot go in, as JSON
//   branch [date]                the release branch name for the date (today
//                                by default), with a suffix when one exists
//   start <branch> <prs...>      creates the branch from origin/main, pushes
//                                it and points each PR's base at it
//   restore <prs...>             points each PR's base back at main
//   merge <prs...>               merges each PR's head into the checked-out
//                                branch, in the order given, resolving the
//                                changelogs and the lockfile
//   verify <prs...>              fails unless GitHub shows every PR merged
//   proposal                     the bump each app's [Unreleased] asks for
//   bump <app=level...> [--date] bumps each named app (desktop, relay, mobile,
//                                native) by patch|minor|major, with every copy
//                                of the version, and dates its changelog
//
// `start` and `restore` take `--dry-run`. Everything above the CLI is pure and
// takes file contents as arguments, so scripts/release-branch.test.mjs runs
// without git or gh.
/* global URL, console, process */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { GRADLE, LOCK, PACKAGE as MOBILE_PACKAGE, XCODE, nativeVersion } from './check-versions.mjs'

export const DESKTOP_PACKAGE = 'desktop/package.json'
export const RELAY_PACKAGE = 'relay/package.json'
export const BASE = 'main'

export const APPS = {
  desktop: { package: DESKTOP_PACKAGE, workspace: 'desktop', changelog: 'desktop/CHANGELOG.md' },
  relay: { package: RELAY_PACKAGE, workspace: 'relay', changelog: 'relay/CHANGELOG.md' },
  mobile: { package: MOBILE_PACKAGE, workspace: 'mobile', changelog: 'mobile/CHANGELOG.md' },
}
const CHANGELOGS = new Set(Object.values(APPS).map((app) => app.changelog))
const LEVELS = ['patch', 'minor', 'major']

// ---------------------------------------------------------------- the input

/** `150-157`, `160,162` and `#170` into sorted, distinct numbers. */
export function parseRanges(args) {
  const numbers = new Set()
  for (const part of args.flatMap((arg) => arg.split(',')).map((p) => p.trim().replace(/^#/, ''))) {
    if (part === '') continue
    const range = /^(\d+)\s*-\s*#?(\d+)$/.exec(part)
    if (range) {
      const [from, to] = [Number(range[1]), Number(range[2])]
      if (from > to) throw new Error(`${part}: the range goes backwards`)
      for (let n = from; n <= to; n++) numbers.add(n)
    } else if (/^\d+$/.test(part)) numbers.add(Number(part))
    else throw new Error(`${part}: not a PR number or a range`)
  }
  return [...numbers].sort((a, b) => a - b)
}

/** `release/<date>`, or `release/<date>-2` and up when that branch exists. */
export function releaseBranchName(date, existing) {
  const taken = new Set(existing)
  let name = `release/${date}`
  for (let n = 2; taken.has(name); n++) name = `release/${date}-${n}`
  return name
}

// ------------------------------------------------------------ which PRs fit

/** How a PR's checks stand: `passed`, `pending`, `failed` or `none`. */
export function checksState(rollup = []) {
  if (rollup.length === 0) return 'none'
  let pending = false
  for (const check of rollup) {
    // A CheckRun has status and conclusion; a StatusContext has state.
    const result = (check.conclusion || check.state || '').toUpperCase()
    const status = (check.status || '').toUpperCase()
    if (
      ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(
        result,
      )
    ) {
      return 'failed'
    }
    if (result === 'PENDING' || result === 'EXPECTED' || (status && status !== 'COMPLETED'))
      pending = true
  }
  return pending ? 'pending' : 'passed'
}

/**
 * Why each PR cannot go into the release, and the order the rest merge in.
 * A PR whose base is another candidate's branch is stacked on it and merges
 * after it; any other base than main keeps it out.
 */
export function classify(prs) {
  const byHead = new Map(prs.map((pr) => [pr.headRefName, pr]))
  const rows = prs.map((pr) => {
    const blockers = []
    const notes = []
    let stackedOn
    if (pr.state !== 'OPEN') blockers.push(pr.state === 'MERGED' ? 'already merged' : 'closed')
    if (pr.isDraft) blockers.push('draft')
    if (pr.mergeable === 'CONFLICTING') blockers.push(`conflicts with ${pr.baseRefName}`)
    const checks = checksState(pr.statusCheckRollup)
    if (checks === 'failed') blockers.push('checks failed')
    if (checks === 'pending') notes.push('checks still running')
    if (pr.baseRefName !== BASE) {
      const parent = byHead.get(pr.baseRefName)
      if (parent) {
        stackedOn = parent.number
        notes.push(`stacked on #${parent.number}`)
      } else blockers.push(`base is ${pr.baseRefName}`)
    }
    return {
      number: pr.number,
      title: pr.title,
      author: pr.author?.login ?? '',
      dependabot: isDependabot(pr),
      labels: (pr.labels ?? []).map((l) => l.name),
      checks,
      stackedOn,
      blockers,
      notes,
      url: pr.url,
    }
  })
  // A stacked PR is out when what it stands on is out.
  const out = new Set()
  for (let changed = true; changed;) {
    changed = false
    for (const row of rows) {
      if (out.has(row.number)) continue
      const parentOut = row.stackedOn !== undefined && out.has(row.stackedOn)
      if (row.blockers.length > 0 || parentOut) {
        if (parentOut && row.blockers.length === 0)
          row.blockers.push(`#${row.stackedOn} cannot go in`)
        out.add(row.number)
        changed = true
      }
    }
  }
  const eligible = rows.filter((row) => row.blockers.length === 0)
  return { rows, order: mergeOrder(eligible) }
}

export const isDependabot = (pr) => /^(app\/)?dependabot(\[bot\])?$/.test(pr.author?.login ?? '')

/** By number, a stacked PR after the one it stands on; Dependabot last. */
export function mergeOrder(rows) {
  const sorted = [...rows].sort(
    (a, b) => Number(a.dependabot) - Number(b.dependabot) || a.number - b.number,
  )
  const placed = new Set()
  const order = []
  const visit = (row) => {
    if (placed.has(row.number)) return
    const parent = sorted.find((r) => r.number === row.stackedOn)
    if (parent) visit(parent)
    placed.add(row.number)
    order.push(row.number)
  }
  sorted.forEach(visit)
  return order
}

// ------------------------------------------------------- what a PR reaches

/** Paths that never ship: documents, tests, CI, the website, tooling. */
const NOT_SHIPPED = [
  /^docs\//,
  /^site\//,
  /^\.github\//,
  /^\.claude\//,
  /^\.githooks\//,
  /^scripts\//,
  /(^|\/)test\//,
  /\.test\.[cm]?[jt]sx?$/,
  /(^|\/)(CLAUDE|AGENTS|README)\.md$/,
]

/**
 * The apps a PR's paths reach (root CLAUDE.md → Versions), `sure` and
 * `maybe`. `shared/` may or may not reach the relay, and `web/src` outside
 * `web/src/mobile` reaches the phone only when the phone imports it.
 */
export function reaches(paths) {
  const sure = new Set()
  const maybe = new Set()
  for (const path of paths) {
    if (CHANGELOGS.has(path) || NOT_SHIPPED.some((re) => re.test(path))) continue
    if (/^(desktop|server|web|shared|browser-extension|linux)\//.test(path)) sure.add('desktop')
    if (/^relay\//.test(path)) sure.add('relay')
    if (/^shared\//.test(path)) {
      maybe.add('relay')
      sure.add('mobile')
    }
    if (/^mobile\//.test(path) || /^web\/src\/mobile\//.test(path)) sure.add('mobile')
    else if (/^web\/src\//.test(path)) maybe.add('mobile')
    if (/^mobile\/(android|ios)\//.test(path) || path === 'mobile/capacitor.config.ts')
      sure.add('native')
    // A root package.json or lockfile change is a dependency: which app it
    // reaches depends on the package.
    if (path === 'package.json' || path === LOCK) maybe.add('desktop')
  }
  for (const app of sure) maybe.delete(app)
  return { sure: [...sure].sort(), maybe: [...maybe].sort() }
}

/** Apps a PR reaches by its paths whose changelog it adds no line to. */
export function missingChangelogs(paths) {
  const touched = new Set(paths)
  return reaches(paths)
    .sure.filter((app) => app !== 'native')
    .filter((app) => !touched.has(APPS[app].changelog))
}

// ------------------------------------------------------------------ merging

const CONFLICT = /^<{7}[^\n]*\n([\s\S]*?)^={7}\n([\s\S]*?)^>{7}[^\n]*\n/gm

/**
 * Every conflict kept from both sides, ours first: changelog lines add up.
 * A diff3 conflict's base part is dropped. tidyUnreleased then puts lines
 * back under one heading of each group.
 */
export function unionConflicts(text) {
  return text.replace(
    CONFLICT,
    (_, ours, theirs) => ours.replace(/^\|{7}[^\n]*\n[\s\S]*$/m, '') + theirs,
  )
}

const SECTION_ORDER = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security']

/** The [Unreleased] section of a changelog: its bounds and its `### ` groups. */
function unreleased(changelog) {
  const start = changelog.search(/^## \[Unreleased\][^\n]*\n/m)
  if (start === -1) throw new Error('no ## [Unreleased] heading')
  const headingEnd = changelog.indexOf('\n', start) + 1
  const next = changelog.slice(headingEnd).search(/^## /m)
  const end = next === -1 ? changelog.length : headingEnd + next
  const groups = new Map()
  let current
  for (const line of changelog.slice(headingEnd, end).split('\n')) {
    const heading = /^### (.+?)\s*$/.exec(line)
    if (heading) {
      current = heading[1]
      if (!groups.has(current)) groups.set(current, [])
    } else if (line.trim() !== '') {
      if (!current) throw new Error(`a line under [Unreleased] outside any ### group: ${line}`)
      groups.get(current).push(line)
    }
  }
  return { start, headingEnd, end, groups }
}

/** [Unreleased] with each `### ` group once, in Keep a Changelog's order, no line twice. */
export function tidyUnreleased(changelog) {
  const { headingEnd, end, groups } = unreleased(changelog)
  const body = [...groups.keys()]
    .filter((name) => groups.get(name).length > 0)
    .sort((a, b) => rank(a) - rank(b))
    .map((name) => `### ${name}\n${[...new Set(groups.get(name))].join('\n')}\n`)
    .join('')
  const after = changelog.slice(end)
  return changelog.slice(0, headingEnd) + body + (after ? `\n${after}` : '')
}
const rank = (name) => {
  const i = SECTION_ORDER.indexOf(name)
  return i === -1 ? SECTION_ORDER.length : i
}

// ---------------------------------------------------------------- bumping

/** What [Unreleased] asks for: `minor` for anything added, `patch` for the rest. */
export function unreleasedLevel(changelog) {
  const { groups } = unreleased(changelog)
  const filled = [...groups].filter(([, lines]) => lines.length > 0).map(([name]) => name)
  if (filled.length === 0) return null
  return filled.includes('Added') ? 'minor' : 'patch'
}

export function bumpVersion(version, level) {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(version)
  if (!m) throw new Error(`"${version}" is not a plain x.y.z version`)
  const [major, minor, patch] = m.slice(1).map(Number)
  if (level === 'major') return `${major + 1}.0.0`
  if (level === 'minor') return `${major}.${minor + 1}.0`
  if (level === 'patch') return `${major}.${minor}.${patch + 1}`
  throw new Error(`"${level}" is not patch, minor or major`)
}

/** `## [Unreleased]` becomes the version, under a fresh empty one. */
export function releaseChangelog(changelog, version, date) {
  const { start, headingEnd } = unreleased(changelog)
  return `${changelog.slice(0, start)}## [Unreleased]\n\n## [${version}] — ${date}\n${changelog.slice(headingEnd).replace(/^\n+/, '')}`
}

export function setPackageVersion(json, version) {
  if (!/^\s*"version": "[^"]*"/m.test(json)) throw new Error('no "version" in the package')
  return json.replace(/^(\s*"version": )"[^"]*"/m, `$1"${version}"`)
}

export function setLockVersion(lock, workspace, version) {
  const parsed = JSON.parse(lock)
  if (!parsed.packages?.[workspace]) throw new Error(`${LOCK} has no packages["${workspace}"]`)
  parsed.packages[workspace].version = version
  return `${JSON.stringify(parsed, null, 2)}\n`
}

export function setNative(gradle, xcode, name, code) {
  return {
    gradle: gradle
      .replace(/^(\s*versionName )"[^"]+"/m, `$1"${name}"`)
      .replace(/^(\s*versionCode )\d+/m, `$1${code}`),
    xcode: xcode
      .replace(/\bMARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${name};`)
      .replace(/\bCURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${code};`),
  }
}

/**
 * Every file a bump changes, as { path: new contents }. `levels` maps desktop,
 * relay, mobile and native to patch|minor|major; a native bump needs the app
 * version to stay at or above it.
 */
export function bump(read, levels, date) {
  const files = {}
  const get = (path) => files[path] ?? read(path)
  const versions = {}
  for (const [app, { package: pkg, workspace, changelog }] of Object.entries(APPS)) {
    const level = levels[app]
    if (!level) continue
    const from = JSON.parse(get(pkg)).version
    const to = bumpVersion(from, level)
    files[pkg] = setPackageVersion(get(pkg), to)
    files[LOCK] = setLockVersion(get(LOCK), workspace, to)
    files[changelog] = releaseChangelog(get(changelog), to, date)
    versions[app] = { from, to }
  }
  if (levels.native) {
    const { name, code } = nativeVersion(get(GRADLE))
    const to = bumpVersion(name, levels.native)
    const app = versions.mobile?.to ?? JSON.parse(get(MOBILE_PACKAGE)).version
    if (compareVersions(app, to) < 0) {
      throw new Error(
        `the native version ${to} would be above the app version ${app}: bump mobile too`,
      )
    }
    const next = setNative(get(GRADLE), get(XCODE), to, Number(code) + 1)
    files[GRADLE] = next.gradle
    files[XCODE] = next.xcode
    versions.native = { from: `${name} (${code})`, to: `${to} (${Number(code) + 1})` }
  }
  return { files, versions }
}

const compareVersions = (a, b) => {
  const [pa, pb] = [a, b].map((v) => v.split('.').map(Number))
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return Math.sign(pa[i] - pb[i])
  return 0
}

/** The bump each app's [Unreleased] asks for, from what is in the files now. */
export function proposal(read) {
  const result = {}
  for (const [app, { package: pkg, changelog }] of Object.entries(APPS)) {
    const current = JSON.parse(read(pkg)).version
    const level = unreleasedLevel(read(changelog))
    result[app] = { current, level, next: level ? bumpVersion(current, level) : current }
  }
  const { name, code } = nativeVersion(read(GRADLE))
  result.native = { current: `${name} (${code})` }
  return result
}

// --------------------------------------------------------------------- CLI

const root = fileURLToPath(new URL('../', import.meta.url))
const sh = (command, args, options = {}) =>
  execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  }).trim()
const gh = (...args) => sh('gh', args)
const git = (...args) => sh('git', args)
const read = (path) => readFileSync(new URL(path, `file://${root}`), 'utf8')
const write = (path, text) => writeFileSync(new URL(path, `file://${root}`), text)
const today = () => new Date().toLocaleDateString('sv-SE')
const PR_FIELDS =
  'number,title,state,isDraft,baseRefName,headRefName,author,labels,mergeable,statusCheckRollup,files,url'

function viewPr(number) {
  try {
    return JSON.parse(gh('pr', 'view', String(number), '--json', PR_FIELDS))
  } catch {
    return null // an issue number, or nothing
  }
}

function collect(args) {
  const numbers = parseRanges(args)
  const prs = numbers.map(viewPr).filter(Boolean)
  const dependabot = JSON.parse(
    gh(
      'pr',
      'list',
      '--state',
      'open',
      '--base',
      BASE,
      '--author',
      'app/dependabot',
      '--json',
      PR_FIELDS,
    ),
  ).filter((pr) => !numbers.includes(pr.number))
  const all = [...prs, ...dependabot]
  const { rows, order } = classify(all)
  for (const row of rows) {
    const paths = all.find((pr) => pr.number === row.number).files.map((f) => f.path)
    row.reaches = reaches(paths)
    row.missingChangelogs = row.dependabot ? [] : missingChangelogs(paths)
    row.files = paths
  }
  const notPrs = numbers.filter((n) => !prs.some((pr) => pr.number === n))
  console.log(JSON.stringify({ order, notPrs, prs: rows }, null, 2))
}

function branch(date = today()) {
  git('fetch', '--quiet', 'origin')
  const existing = git('branch', '-r', '--list', 'origin/release/*')
    .split('\n')
    .map((b) => b.trim().replace(/^origin\//, ''))
  console.log(releaseBranchName(date, existing))
}

function retarget(base, numbers, dryRun) {
  for (const n of numbers) {
    if (dryRun) console.log(`would point #${n} at ${base}`)
    else {
      gh('pr', 'edit', String(n), '--base', base)
      console.log(`#${n} → ${base}`)
    }
  }
}

function start([name, ...rest], dryRun) {
  if (!/^release\/[\w.-]+$/.test(name ?? ''))
    throw new Error('start needs a release/<date> branch name')
  const numbers = parseRanges(rest)
  git('fetch', '--quiet', 'origin')
  if (dryRun) console.log(`would push origin/${BASE} as ${name}`)
  else {
    git('push', 'origin', `refs/remotes/origin/${BASE}:refs/heads/${name}`)
    console.log(`${name} created from origin/${BASE}`)
  }
  retarget(name, numbers, dryRun)
}

function merge(args) {
  const current = git('branch', '--show-current')
  if (!current.startsWith('release/'))
    throw new Error(`merge runs on a release/ branch, this is ${current || 'a detached HEAD'}`)
  if (git('status', '--porcelain', '--untracked-files=no') !== '')
    throw new Error('the working tree has changes: commit or drop them first')
  const numbers = args.flatMap((a) => a.split(',')).map((a) => Number(a.replace(/^#/, '')))
  const repo = JSON.parse(gh('repo', 'view', '--json', 'nameWithOwner')).nameWithOwner
  for (const n of numbers) {
    const pr = JSON.parse(gh('pr', 'view', String(n), '--json', 'title,headRefName'))
    git('fetch', '--quiet', 'origin', `refs/pull/${n}/head`)
    const message = `Merge pull request #${n} from ${repo.split('/')[0]}/${pr.headRefName}\n\n${pr.title}`
    try {
      git('merge', '--no-ff', '--no-edit', '-m', message, 'FETCH_HEAD')
      console.log(`#${n} merged`)
      continue
    } catch {
      // resolved below
    }
    const conflicted = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)
    const unresolved = conflicted.filter((path) => !CHANGELOGS.has(path) && path !== LOCK)
    if (unresolved.length > 0) {
      throw new Error(
        `#${n} conflicts in ${unresolved.join(', ')}: resolve them, \`git commit --no-edit\`, ` +
          `then run merge again with the PRs after #${n}`,
      )
    }
    for (const path of conflicted.filter((p) => CHANGELOGS.has(p))) {
      write(path, tidyUnreleased(unionConflicts(read(path))))
      git('add', path)
    }
    if (conflicted.includes(LOCK)) {
      git('checkout', '--ours', LOCK)
      sh('npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'])
      git('add', LOCK)
    }
    git('commit', '--no-edit')
    console.log(`#${n} merged, resolved ${conflicted.join(', ')}`)
  }
}

function verify(args) {
  const numbers = parseRanges(args)
  const open = numbers.filter(
    (n) => JSON.parse(gh('pr', 'view', String(n), '--json', 'state')).state !== 'MERGED',
  )
  if (open.length > 0)
    throw new Error(`not merged on GitHub yet: ${open.map((n) => `#${n}`).join(', ')}`)
  console.log(`all merged: ${numbers.map((n) => `#${n}`).join(', ')}`)
}

function bumpCommand(args) {
  const levels = {}
  let date = today()
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--date') date = args[++i]
    else {
      const [app, level] = args[i].split('=')
      if (!['desktop', 'relay', 'mobile', 'native'].includes(app) || !LEVELS.includes(level)) {
        throw new Error(`${args[i]}: expected <desktop|relay|mobile|native>=<patch|minor|major>`)
      }
      levels[app] = level
    }
  }
  const { files, versions } = bump(read, levels, date)
  for (const [path, text] of Object.entries(files)) write(path, text)
  console.log(JSON.stringify(versions, null, 2))
}

function main([command, ...args]) {
  const dryRun = args.includes('--dry-run')
  const rest = args.filter((a) => a !== '--dry-run')
  switch (command) {
    case 'collect':
      return collect(rest)
    case 'branch':
      return branch(rest[0])
    case 'start':
      return start(rest, dryRun)
    case 'restore':
      return retarget(BASE, parseRanges(rest), dryRun)
    case 'merge':
      return merge(rest)
    case 'verify':
      return verify(rest)
    case 'proposal':
      return console.log(JSON.stringify(proposal(read), null, 2))
    case 'bump':
      return bumpCommand(rest)
    default:
      throw new Error(
        'usage: release-branch.mjs collect|branch|start|restore|merge|verify|proposal|bump … (see the top of the file)',
      )
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2))
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
