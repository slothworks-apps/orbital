---
id: record-codex-sessions-for-the-tests
title: Record Codex sessions for the tests, and check a new Codex
type: runbook
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-codex-control-design
  - record-claude-sessions-for-the-tests
tags:
  - tests
  - sessions
  - codex
---
# Record Codex sessions for the tests, and check a new Codex

`server/test/codex/recordings.test.ts` replays recorded `codex app-server`
processes through the Codex driver and the Runner, and compares everything that
comes out with a stored file. Recording and checking need an installed `codex`,
but no account and no network: the model behind it is made up and runs on
localhost, and every scenario gets a throwaway `CODEX_HOME` and home folder.

| what | where |
|---|---|
| scenarios, with what the model does in each | `server/test/codex/scenarios.ts` |
| the made-up model and MCP server | `server/test/codex/model.ts` |
| recordings and expected output | `server/test/codex/recorded/<scenario>/` |
| the scripts | `server/test/codex/record.ts`, `server/test/codex/check.ts` |

Everything below runs from `server/`. Without `--codex` the scripts take the
`codex` on the `PATH`. To try a version without installing it, put it in a folder
of its own: `npm install --prefix <folder> @openai/codex@<version>`, then
`--codex <folder>/node_modules/.bin/codex`.

## Check a new version of Codex

```bash
npx tsx test/codex/check.ts --codex <path>
```

It plays every scenario and says `same`, or `DIFFERENT` with the lines the user
would no longer see (`-`) and the new ones (`+`). Nothing is written.

| it says | do |
|---|---|
| only the models differ | Nothing: Codex has a new list. |
| a row, an ask or a status differs | Look at what Codex sends now, fix the driver, record the scenario again. |
| `gave up waiting for …` | Codex no longer does what the driver waits for. The last outputs are below it. |
| `… is too old for Orbital` | It is older than `LOWEST_CODEX_VERSION` in `process.ts`. |

One scenario that differs once and not again was a race, not a change. Word the
scenario so that it cannot happen.

## Record

```bash
npx tsx test/codex/record.ts [<scenario>]... --codex <path>
UPDATE_RECORDINGS=1 npx vitest run test/codex/recordings.test.ts
npx vitest run test/codex/recordings.test.ts
```

Without a name it records them all. The recordings are cleaned as they are
written: paths, ids, times, ports, and what Codex says about the computer. Read
the diff of both the `.jsonl` files and `expected.json` before you commit: the
second is what Orbital does today, right or wrong, and from now on it is held to
it.

A scenario can bring lines of Codex's configuration (`config`) and hooks (`hooks`),
which are trusted in the throwaway `CODEX_HOME` first: Codex runs no other. What the
scenario itself does without Codex hearing of it, like a mode changed during a turn,
is in the recording too, so that the replay does it at the same moment.

Raise `LOWEST_CODEX_VERSION` only when the driver starts to need something an
older Codex does not have, not with every recording.

## When a replay fails

- **A diff**: Orbital puts out something else than before. When that is what the
  change is for, update the expected files and say why in the commit.
- **`Orbital wrote something else …`, `Orbital never wrote …`**: the driver says
  something else to Codex than in the recording, so the rest no longer follows.
  When that is on purpose, record the scenario again.

## What this does not show

How a real model behaves, login, real limits and a generated image. Those need an
account and are tried by hand before a release.
