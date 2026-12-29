---
id: record-claude-sessions-for-the-tests
title: Record Claude sessions for the tests
type: runbook
status: in-force
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
tags:
  - tests
  - sessions
  - sdk
  - privacy
---
# Record Claude sessions for the tests

`server/test/recordings.test.ts` replays recorded Claude Agent SDK streams
through the Runner and compares everything that comes out with a stored file
([[2026-12-29-more-than-one-ai-provider-design]] § Step 1). This is how the
recordings are made. Recording runs real sessions and uses a little of the
plan; replaying does not.

| what | where |
|---|---|
| scenarios | `server/test/recordings/scenarios/` |
| recordings and expected output | `server/test/recordings/recorded/<scenario>/` |
| the record script | `server/test/recordings/record.ts` |

The repository is public. A recording is made under a Claude profile of its
own, never `~/.claude`: the script refuses that one.

## 1. Log in a clean profile, once

```bash
mkdir -p "$HOME/claude-recordings"
CLAUDE_CONFIG_DIR="$HOME/claude-recordings" claude
```

Log in, then leave with `/exit`. Add no plugins, MCP servers, hooks or
`CLAUDE.md` there. Pass the same absolute path from then on: on macOS the CLI
finds the login by the path as it was written.

## 2. Record

From `server/`:

```bash
npx tsx test/recordings/record.ts answer-then-second-turn \
  --config-dir "$HOME/claude-recordings" --private "Full Name"
```

- Without a scenario name the script lists them.
- `--private` can be repeated. Give whatever the script cannot know: a full
  name, a company, a nickname. The account, the user name, the host name and
  the folders it reads itself. Each longer part of a name is looked for on its
  own too, with or without accents; give a short one by itself.
- Do not run it with other work in mind: the scenarios allow the shell commands
  the model asks for, in a fresh temporary folder.

The script writes the raw recording to a temporary folder and prints where,
cleans it, checks it, and stores it only when the check finds nothing.

| it says | do |
|---|---|
| `gave up waiting for …` | The model did something else than it was asked. Look at the raw files, then record again, or word the prompt in the scenario better. |
| `still holds something private` | Each line names the file, the line and the field. Extend `clean.ts`, with a test, and clean the same raw recording again (below). |
| `names no account` | The profile is not logged in. |

To clean again without recording again:

```bash
npx tsx test/recordings/record.ts answer-then-second-turn \
  --config-dir "$HOME/claude-recordings" --private "Full Name" --from <raw folder>
```

## 3. Read it

Read every line of the new `.jsonl` files before they are committed. The check
knows patterns and the names it was given; only a person sees that a sentence
says something about somebody. Also see that the scenario happened: the denied
tool is there, the shell outlived its turn.

Then delete the raw folder. It holds what the cleaning took out.

## 4. Write the expected output

```bash
UPDATE_RECORDINGS=1 npx vitest run test/recordings.test.ts
npx vitest run test/recordings.test.ts
```

The first writes `expected.json` for every recording, the second has to pass
without the variable. Read the new file: it is what Orbital does today, right
or wrong, and from now on it is held to it.

## When a replay fails later

- **A diff**: Orbital puts out something else than before. When that is what
  the change is for, update the expected files as above and say why in the
  commit. Otherwise it is a regression.
- **`Orbital never did …`, `Orbital did something else …`**: Orbital no longer
  gives the SDK what it gave it in the recording, so the rest of the recording
  no longer follows. When that is on purpose, record the scenario again.
- **`recorded/<name> has no scenario`**: the scenario was renamed or removed;
  move or delete its folder.
