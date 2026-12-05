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
   directory it runs under — unless that environment already sets it. A
   value the user set is their choice and stays, and item 4 then
   leaves the foreground cap to the CLI.
2. **A kept shell asks for the longest deadline.** The `PreToolUse` hook
   that enforces the `[wait]`/`[keep]` marker gives a `[keep]` background
   `Bash` without a positive numeric `timeout` the value
   `KEPT_SHELL_TIMEOUT_MS`, through `updatedInput`, with no permission
   decision: the CLI then asks `canUseTool` as it would have, and Orbital's
   permission cards are unchanged. A `[keep]` shell whose agent gave its own
   `timeout` keeps it.
3. **A waited-on shell is bounded.** A `[wait]` shell without a `timeout`
   gets `WAIT_SHELL_DEFAULT_TIMEOUT_MS`; one asking for more than
   `WAIT_SHELL_MAX_TIMEOUT_MS` is cut to it. The session instructions say
   both, so the agent asks for a longer timeout for a task it expects to
   take longer. A test suite that hangs no longer holds the session
   `working` for the CLI's full default deadline.
4. **A foreground call keeps the CLI's own cap.** Raising
   `BASH_MAX_TIMEOUT_MS` also raises the longest `timeout` the CLI offers a
   foreground `Bash`, and a foreground call blocks the turn until that
   timeout moves it to the background. While Orbital owns the variable,
   the hook cuts a foreground `timeout` above `FOREGROUND_MAX_TIMEOUT_MS`,
   the CLI's cap without it, to that value.

A kept shell still ends when it is stopped from the task list, when the
agent stops it, and when its session's CLI process ends.

A `BASH_MAX_TIMEOUT_MS` set in the `env` of a Claude directory's
`settings.json` is applied by the CLI over the process environment, which
Orbital does not read. Such a value replaces Orbital's, and a kept shell
is stopped at the CLI's background cap (2 hours) again, with no sign in
Orbital.

Terminal sessions are not changed: Orbital shows them and does not run
them, and the hook and the environment reach only the sessions it runs.

## Scope

For anyone who lets an agent run a dev server or a watcher in an Orbital
session. On by default, with no setting: nobody wants a server killed at
an arbitrary deadline, and a shell left running on purpose is what
`[keep]` says.

After updating, a dev server started by an agent keeps running past 30
minutes, and a waited-on shell is stopped sooner unless the agent asks for
longer. The cost: a kept shell keeps its session awake (the Runner's
`keepsAwake`), so a server the agent forgets to stop keeps its session's
CLI process alive until it is stopped, where the CLI's deadline used to
end it after 30 minutes. It stays listed with the session's background
tasks, and the session instructions ask the agent to stop what it
started.

A `BASH_MAX_TIMEOUT_MS` the user set in the environment is kept.

## Phone

Nothing of its own: the deadline is decided on the Mac, and the phone
already lists and stops a session's background tasks through the same
routes.

## Testing

- The hook: a `[keep]` shell without a positive numeric `timeout` gets
  `KEPT_SHELL_TIMEOUT_MS`; a `[wait]` shell gets the default or is cut to
  the maximum; a foreground call is cut to the CLI's cap only while Orbital
  owns it; every change comes with no decision.
- The environment: Orbital's variables reach the session under a Claude
  directory's environment and under the server's; a user's own
  `BASH_MAX_TIMEOUT_MS` stays.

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
