// build-deb.mjs refuses to build a package without the web app: the
// desktop shell off the Mac and the headless server's 127.0.0.1 UI both
// serve /usr/lib/orbital/web (spec 2026-12-12-windows-and-linux-desktop-design).
// The package's contents are checked where it is really built, in CI's
// `build (linux package)` job.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { buildDeb } from './build-deb.mjs'

const dirs = []
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

function checkout(files) {
  const root = mkdtempSync(join(tmpdir(), 'orbital-build-deb-'))
  dirs.push(root)
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  return root
}

test('a checkout without the built web app is refused before anything is fetched', async () => {
  const root = checkout({
    'desktop/package.json': JSON.stringify({ version: '1.2.3' }),
    'server/dist/index.mjs': '',
    'server/dist/standingCheck.mjs': '',
    'server/dist/cli.mjs': '',
    'server/drizzle/0000.sql': '',
  })
  await assert.rejects(buildDeb({ root, outDir: join(root, 'out') }), /web[/\\]dist[/\\]index\.html is missing: run npm run build -w web/)
})
