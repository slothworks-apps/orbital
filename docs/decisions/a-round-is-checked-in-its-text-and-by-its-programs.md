---
id: a-round-is-checked-in-its-text-and-by-its-programs
title: A round's commands are checked twice, in their text and as each program runs
status: in-force
type: adr
domain: sessions
related:
  - 2027-01-02-standing-agents-design
  - a-standing-agent-works-in-rounds
  - standing-agents
tags:
  - standing-agents
  - runner
---
# A round's commands are checked twice

## Context

A round runs in `bypassPermissions`: nobody is there to answer a prompt. What
keeps it from merging, releasing or pushing elsewhere is a check before each
call. The first check read the text of each shell line. Every spelling it
missed was one more to add: a comment with an apostrophe, `xargs`, `find
-exec`, `env -u`, a pipe into a shell, a GraphQL query built by a heredoc.
Patching each one never ends.

## Decision

Two layers, one rule set (`server/src/standing/rules.ts`: `programGoesOut`,
the program and its arguments).

1. **The text check** (`guard.ts`, before each shell call). It reads the line,
   refuses what it cannot read (an unclosed quote or bracket), skips comments,
   unwraps the wrappers it knows (`env`, `sudo`, `timeout`, `xargs`, `find
   -exec`, `sh -c`, `npx`), refuses a shell that reads its commands from its
   input, and refuses the text that names Orbital's token file or its port. It
   explains each refusal in the round's own words. It is the first layer, and
   it is a reading, not a parse.
2. **The shims** (`shims.ts`, `shimCheck.ts`). A folder per round holds one
   script for each program a round may reach (git, gh, glab, npm, docker,
   claude, curl, and the publishers). The round's shell runs with that folder
   first on its PATH: the session's environment sets it, and the Bash hook puts
   it into each command, because the shell's own snapshot of the user's setup
   sets PATH again before every command. A shim asks the check for the real
   argv, refuses by the same rules, and otherwise runs the real program, found
   on the PATH without the folder, so nothing calls itself.

The round's bounds are frozen when it starts: its branch, and the tools its
agent may use, as they were. A tool the user takes away later is taken away
from the running round at once (the bounds only narrow). The folder is removed
when the round ends, and all of them are swept at a start.

Unfinished work is **never committed by Orbital**. A worktree with changes
not committed, one no longer on its round's branch, or one whose state git
cannot read stays where it is, and the round's record says so. Nothing is
committed that a hook has not seen.

## What each layer holds

| | text check | shims |
|---|---|---|
| merging, releasing, publishing, `docker push`, `terraform apply` | yes, in the words a command names | yes, whatever wraps the call |
| a push to anything but `origin` and the round's branch, a remote added or re-pointed | yes | yes |
| `--no-verify`, `core.hooksPath`, `remote.*` and `url.*` config | yes | yes |
| `gh api` writes, GraphQL mutations and queries that are not written out | yes | yes, judged on the query as it arrives |
| `curl` or `wget` to a git host's API that writes | yes | yes, judged on the arguments |
| MCP tools and resources | yes (`guard.ts` `goesOut`) | not a shell matter |
| Orbital's token file and port | yes, in the text | yes, in a `curl` argument |
| a program named by its absolute path, or one found on no PATH | no | no |
| a program the round writes itself, or an HTTP client it brings | no | no |
| reading the token file with `cat` and sending it elsewhere | refused where the text names the file | no |

Neither layer is a sandbox. What a round can do is what the machine's
sign-ins allow; the round's branch, the check and the sign-ins are the three
boundaries. The editor says so.

## Consequences

- A new spelling of a command is caught by the shims without a new rule.
- A shim costs a node start: about 30 ms in the app (`standingCheck.mjs`),
  about 150 ms under `tsx` in development.
- The round's Bash commands show one extra line, `export PATH=…`, in the
  round's record. It is the price of the shell snapshot.
- A worktree that holds unfinished work stays on disk until someone removes
  it. Nothing sweeps it, and nothing caps how many there are (open, see the
  domain document).

## Alternatives considered

- **Parsing the shell fully.** Never complete, and it would still miss what
  the shell does at run time.
- **Shims only.** Cannot explain a refusal in the words of the round, and
  does not see a command that is never run through PATH.
- **Committing leftovers with the hooks on.** Keeps the worktree clean, but
  puts a commit on the round's branch that the user did not read, and a
  refused commit would still need a worktree kept. Leaving the work where it is
  is simpler and loses nothing.
