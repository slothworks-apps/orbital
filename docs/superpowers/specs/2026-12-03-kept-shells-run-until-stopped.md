---
id: 2026-12-03-kept-shells-run-until-stopped
title: A kept shell runs until it is stopped
status: done
type: spec
domain: sessions
related:
  - 2026-10-08-kept-shells-design
  - 2026-09-28-background-tasks-design
tags:
  - runner
  - background-tasks
---
# A kept shell runs until it is stopped

## Problem

The CLI stops every background shell at a deadline: the call's `timeout`,
or a default when it has none, capped by a maximum. In a session Orbital
runs (streaming input) the default is 30 minutes and the cap 2 hours;
a single-shot `claude -p` uses 10 minutes. Both come from the CLI and
its server-side flags, and either may change with a CLI release. When the
deadline passes, the shell is killed and the agent is told it "was stopped
after reaching its background time limit".

That fits a test suite, and it does not fit a dev server. A `[keep]` shell
([[2026-10-08-kept-shells-design]]) is one the agent leaves running on
purpose: the server behind a page the user is trying out in a browser,
a watcher. Killed after 30 minutes, the user loses it in the middle of
trying the work out.

The CLI has a switch that turns the deadline off (`disableBackgroundDeadline`),
but it is internal: only `claude mcp serve` sets it, and neither the SDK nor
an environment variable reaches it.

## Behaviour

1. **The cap is lifted.** Every session Orbital runs gets
   `BASH_MAX_TIMEOUT_MS` set to `KEPT_SHELL_TIMEOUT_MS` (2^31 − 1 ms,
   about 24.8 days, the longest timer the CLI can arm), whatever Claude
   directory it runs under.
2. **A kept shell asks for the longest deadline.** The `PreToolUse` hook
   that enforces the `[wait]`/`[keep]` marker gives a `[keep]` background
   `Bash` without a positive numeric `timeout` that timeout, through
   `updatedInput`, with no permission decision: the CLI then asks
   `canUseTool` as it would have, and Orbital's permission cards are
   unchanged.
3. **Everything else is as the CLI decides.** A `[wait]` shell keeps the
   CLI's default deadline; a `[keep]` shell whose agent gave its own
   `timeout` keeps that one. A kept shell still ends when it is stopped
   from the task list, when the agent stops it, and when its session's CLI
   process ends.

Raising `BASH_MAX_TIMEOUT_MS` also raises the cap an agent may ask for in a
foreground `Bash`. Agents rarely ask for more than the 10 minutes they
could before, and a foreground command that outlives its timeout is moved
to the background, not left blocking.

A kept shell keeps its session awake (the Runner's `keepsAwake`), so a
forgotten dev server now keeps its session's CLI process alive until it is
stopped, where the deadline used to end it after 30 minutes. It is listed
with the session's background tasks, and the session instructions already
ask the agent to stop what it started.

Terminal sessions are not changed: Orbital shows them and does not run
them, and the hook and the environment reach only the sessions it runs.

## Scope

For anyone who lets an agent run a dev server or a watcher in an Orbital
session. On by default, with no setting: nobody wants a server killed at
an arbitrary deadline, and a shell left running on purpose is what
`[keep]` says. After updating, a dev server started by an agent keeps
running past 30 minutes.

## Phone

Nothing of its own: the deadline is decided on the Mac, and the phone
already lists and stops a session's background tasks through the same
routes.

## Testing

- The hook: a `[keep]` background `Bash` without a positive numeric
  `timeout` gets `KEPT_SHELL_TIMEOUT_MS` and no decision; with its own
  timeout, a `[wait]` shell and a foreground `Bash` pass untouched.
- The Runner: Orbital's variables reach the session both under a Claude
  directory's environment and under the server's.

## Built

Built 2026-12-03. Checked once against the real CLI (2.1.332, haiku,
streaming input): a background shell with `timeout` 4000 was killed at
4 s with the "background time limit" notice, and the same happened when
the agent passed no timeout and the hook set it through `updatedInput` —
so the hook's value is the one the CLI uses.

Fixed with it: a session started under a Claude directory (every session
the server starts) received that directory's environment in place of
Orbital's, without `CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS` and
`CLAUDE_CODE_ARTIFACT`. Orbital's variables now go over either.
