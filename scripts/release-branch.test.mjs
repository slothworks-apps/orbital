import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GRADLE, LOCK, XCODE } from './check-versions.mjs'
import {
  bump,
  checksState,
  classify,
  missingChangelogs,
  parseRanges,
  proposal,
  reaches,
  releaseBranchName,
  releaseChangelog,
  tidyUnreleased,
  unionConflicts,
  unreleasedLevel,
} from './release-branch.mjs'

test('parseRanges reads ranges, lists and #', () => {
  assert.deepEqual(parseRanges(['150-153', '160,#162', '151']), [150, 151, 152, 153, 160, 162])
  assert.deepEqual(parseRanges(['#7 - #8']), [7, 8])
  assert.throws(() => parseRanges(['157-150']), /backwards/)
  assert.throws(() => parseRanges(['abc']), /not a PR number/)
})

test('releaseBranchName adds a suffix for a second release on one day', () => {
  assert.equal(releaseBranchName('2026-12-03', ['release/2026-11-23']), 'release/2026-12-03')
  assert.equal(
    releaseBranchName('2026-12-03', ['release/2026-12-03', 'release/2026-12-03-2']),
    'release/2026-12-03-3',
  )
})

test('checksState: a failure wins, then anything not finished', () => {
  assert.equal(checksState([]), 'none')
  assert.equal(
    checksState([
      { status: 'COMPLETED', conclusion: 'SUCCESS' },
      { status: 'COMPLETED', conclusion: 'SKIPPED' },
    ]),
    'passed',
  )
  assert.equal(
    checksState([{ status: 'IN_PROGRESS', conclusion: '' }, { state: 'SUCCESS' }]),
    'pending',
  )
  assert.equal(
    checksState([{ status: 'IN_PROGRESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' }]),
    'failed',
  )
  assert.equal(checksState([{ state: 'ERROR' }]), 'failed')
})

const pr = (number, extra = {}) => ({
  number,
  title: `PR ${number}`,
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: `feat/${number}`,
  author: { login: 'someone' },
  labels: [],
  mergeable: 'MERGEABLE',
  statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
  ...extra,
})

test('classify keeps out what cannot be released, and says why', () => {
  const { rows, order } = classify([
    pr(150),
    pr(151, { state: 'MERGED' }),
    pr(152, { isDraft: true }),
    pr(153, { mergeable: 'CONFLICTING' }),
    pr(154, { statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] }),
    pr(155, { baseRefName: 'someone-elses-branch' }),
  ])
  const why = Object.fromEntries(rows.map((r) => [r.number, r.blockers]))
  assert.deepEqual(why, {
    150: [],
    151: ['already merged'],
    152: ['draft'],
    153: ['conflicts with main'],
    154: ['checks failed'],
    155: ['base is someone-elses-branch'],
  })
  assert.deepEqual(order, [150])
})

test('classify orders a stacked PR after its parent and Dependabot last', () => {
  const { order, rows } = classify([
    pr(160, { baseRefName: 'feat/162' }),
    pr(161, { author: { login: 'app/dependabot' } }),
    pr(162),
  ])
  assert.deepEqual(order, [162, 160, 161])
  assert.deepEqual(rows.find((r) => r.number === 160).notes, ['stacked on #162'])
})

test('classify keeps out a PR stacked on one that cannot go in', () => {
  const { order, rows } = classify([
    pr(170, { isDraft: true }),
    pr(171, { baseRefName: 'feat/170' }),
  ])
  assert.deepEqual(order, [])
  assert.deepEqual(rows.find((r) => r.number === 171).blockers, ['#170 cannot go in'])
})

test('reaches maps paths to apps and skips what never ships', () => {
  assert.deepEqual(reaches(['docs/x.md', 'server/test/a.test.ts', 'site/index.astro']), {
    sure: [],
    maybe: [],
  })
  assert.deepEqual(reaches(['server/src/a.ts']), { sure: ['desktop'], maybe: [] })
  assert.deepEqual(reaches(['shared/src/a.ts']), { sure: ['desktop', 'mobile'], maybe: ['relay'] })
  assert.deepEqual(reaches(['web/src/map/a.tsx']), { sure: ['desktop'], maybe: ['mobile'] })
  assert.deepEqual(reaches(['mobile/android/app/build.gradle']), {
    sure: ['mobile', 'native'],
    maybe: [],
  })
  assert.deepEqual(reaches(['package-lock.json']), { sure: [], maybe: ['desktop'] })
})

test('missingChangelogs names an app reached without a line in its changelog', () => {
  assert.deepEqual(missingChangelogs(['web/src/mobile/a.tsx', 'desktop/CHANGELOG.md']), ['mobile'])
  assert.deepEqual(missingChangelogs(['relay/src/a.ts', 'relay/CHANGELOG.md']), [])
})

const HEAD = '# Changelog\n\nIntro.\n\n'
const OLD = '## [0.51.0] — 2026-11-30\n### Added\n- Old.\n'

test('two PRs adding lines to [Unreleased] merge into one group each', () => {
  const conflicted =
    HEAD +
    '## [Unreleased]\n' +
    '<<<<<<< HEAD\n### Added\n- A.\n### Fixed\n- F.\n' +
    '||||||| base\n' +
    '=======\n### Changed\n- C.\n### Fixed\n- G.\n### Added\n- A.\n' +
    '>>>>>>> FETCH_HEAD\n' +
    '\n' +
    OLD
  assert.equal(
    tidyUnreleased(unionConflicts(conflicted)),
    HEAD + '## [Unreleased]\n### Added\n- A.\n### Changed\n- C.\n### Fixed\n- F.\n- G.\n\n' + OLD,
  )
})

test('tidyUnreleased leaves an empty [Unreleased] as it is', () => {
  const text = `${HEAD}## [Unreleased]\n\n${OLD}`
  assert.equal(tidyUnreleased(text), text)
})

test('unreleasedLevel: minor when something is added, patch otherwise, none when empty', () => {
  assert.equal(unreleasedLevel(`${HEAD}## [Unreleased]\n\n${OLD}`), null)
  assert.equal(unreleasedLevel(`${HEAD}## [Unreleased]\n### Fixed\n- F.\n\n${OLD}`), 'patch')
  assert.equal(
    unreleasedLevel(`${HEAD}## [Unreleased]\n### Fixed\n- F.\n### Added\n- A.\n\n${OLD}`),
    'minor',
  )
})

test('releaseChangelog dates [Unreleased] and opens a new empty one', () => {
  assert.equal(
    releaseChangelog(`${HEAD}## [Unreleased]\n### Fixed\n- F.\n\n${OLD}`, '0.51.1', '2026-12-03'),
    `${HEAD}## [Unreleased]\n\n## [0.51.1] — 2026-12-03\n### Fixed\n- F.\n\n${OLD}`,
  )
})

const repo = () => ({
  'desktop/package.json': '{\n  "name": "desktop",\n  "version": "0.51.0",\n  "private": true\n}\n',
  'relay/package.json': '{\n  "name": "relay",\n  "version": "0.6.3"\n}\n',
  'mobile/package.json': '{\n  "name": "@orbital/mobile",\n  "version": "0.28.0"\n}\n',
  [LOCK]: `${JSON.stringify({ packages: { desktop: { version: '0.51.0' }, relay: { version: '0.6.3' }, mobile: { version: '0.28.0' } } }, null, 2)}\n`,
  'desktop/CHANGELOG.md': `${HEAD}## [Unreleased]\n### Added\n- A.\n\n${OLD}`,
  'relay/CHANGELOG.md': `${HEAD}## [Unreleased]\n\n${OLD}`,
  'mobile/CHANGELOG.md': `${HEAD}## [Unreleased]\n### Fixed\n- F.\n\n${OLD}`,
  [GRADLE]:
    'android {\n    defaultConfig {\n        versionCode 15\n        versionName "0.10.0"\n    }\n}\n',
  [XCODE]:
    'A\n\t\t\t\tCURRENT_PROJECT_VERSION = 15;\n\t\t\t\tMARKETING_VERSION = 0.10.0;\nB\n\t\t\t\tCURRENT_PROJECT_VERSION = 15;\n\t\t\t\tMARKETING_VERSION = 0.10.0;\n',
})

test('proposal reads the level from each [Unreleased]', () => {
  const files = repo()
  assert.deepEqual(
    proposal((p) => files[p]),
    {
      desktop: { current: '0.51.0', level: 'minor', next: '0.52.0' },
      relay: { current: '0.6.3', level: null, next: '0.6.3' },
      mobile: { current: '0.28.0', level: 'patch', next: '0.28.1' },
      native: { current: '0.10.0 (15)' },
    },
  )
})

test('bump changes every copy of a version and dates the changelog', () => {
  const files = repo()
  const { files: out, versions } = bump(
    (p) => files[p],
    { desktop: 'minor', mobile: 'minor', native: 'minor' },
    '2026-12-03',
  )
  assert.deepEqual(versions, {
    desktop: { from: '0.51.0', to: '0.52.0' },
    mobile: { from: '0.28.0', to: '0.29.0' },
    native: { from: '0.10.0 (15)', to: '0.11.0 (16)' },
  })
  assert.match(out['desktop/package.json'], /"version": "0.52.0",\n {2}"private": true/)
  assert.equal(JSON.parse(out[LOCK]).packages.desktop.version, '0.52.0')
  assert.equal(JSON.parse(out[LOCK]).packages.mobile.version, '0.29.0')
  assert.equal(JSON.parse(out[LOCK]).packages.relay.version, '0.6.3')
  assert.match(
    out['desktop/CHANGELOG.md'],
    /## \[Unreleased\]\n\n## \[0\.52\.0\] — 2026-12-03\n### Added/,
  )
  assert.match(out[GRADLE], /versionCode 16\n\s+versionName "0.11.0"/)
  assert.equal(out[XCODE].match(/MARKETING_VERSION = 0.11.0;/g).length, 2)
  assert.equal(out[XCODE].match(/CURRENT_PROJECT_VERSION = 16;/g).length, 2)
  assert.equal(out['relay/package.json'], undefined)
})

test('bump refuses a native version above the app version', () => {
  const files = repo()
  files['mobile/package.json'] = files['mobile/package.json'].replace('0.28.0', '0.10.0')
  assert.throws(() => bump((p) => files[p], { native: 'minor' }, '2026-12-03'), /bump mobile too/)
})
