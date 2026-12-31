---
id: 2026-12-30-auto-compact-window-design
title: Orbital holds the auto-compact window
type: spec
status: done
domain: sessions
related:
  - 2026-09-28-context-compaction-design
  - context-usage-has-one-source
  - 2026-12-29-claude-code-update-notice-design
tags:
  - context
  - compaction
  - settings
---
# Orbital holds the auto-compact window

Sessions in Orbital started compacting at about 367k tokens on models with a
1M window, where they used to reach about 960k. Nothing in Orbital had
changed. Claude Code had: its default window for most 1M models is now 400k,
to lower the cost of long sessions (its changelog, 2.1.334).

Orbital keeps the behaviour it had, says once that Claude Code changed, and
lets the user choose.

## What was measured

CLI 2.1.358, SDK sessions, `getContextUsage()`:

| what was sent | window | compacts at | `autocompactSource` |
|---|---|---|---|
| nothing, before the first turn | 1M | 967k | `model-default` |
| nothing, after the first turn | 400k | 367k | `experiment` |
| `settings.autoCompactWindow: 1000000`, after a turn | 1M | 967k | `settings` |
| `settings.autoCompactWindow: 600000`, after a turn | 600k | 567k | `settings` |
| 1M with `CLAUDE_CODE_AUTO_COMPACT_WINDOW=300000`, before a turn | 300k | 267k | `env` |
| 1M on Haiku 4.5, before a turn | 200k | 167k | `settings` |

- The default is served as an experiment, so it can differ between accounts
  and can change without a CLI update.
- The CLI learns its default a few seconds after it starts. After a quick first
  turn it can still answer 1M (`model-default`); from the second turn on it
  answered 400k every time. A window Orbital sends holds from the start.
- The CLI caps the window at the model's own, so one number serves every model.

## The setting

`auto_compact_window`, Settings › Sessions › COMPACTION › "Compact
automatically at". Shared in a device group, like the limits' settings.

| value | what Orbital sends |
|---|---|
| `full` (default) | 1M, unless the user set a window in Claude Code |
| a token count | that count |
| `claude` | nothing; Claude Code decides |

It goes in the SDK's `settings` option, whose tier beats every settings file.
So `full` steps aside when `settings.json` of the session's Claude directory,
or the project's `.claude/settings.json` or `settings.local.json`, names an
`autoCompactWindow`, top-level or for any model under `modelSettings` (where
`/autocompact` saves it). It steps aside for every model then, even when the
size is one model's: which model a session ends up on is the CLI's to resolve,
and the settings row says so. A size picked in Orbital is a choice made here and
does beat those files. The `CLAUDE_CODE_AUTO_COMPACT_WINDOW` variable beats
both.

It is read as a session starts or resumes. A running session keeps the window
it started with.

Codex sessions are not touched.

## `/autocompact`

The CLI's command writes the size to Claude Code's own settings, for one
model, and what Orbital sends beats it in the running session: typed in
Orbital it would seem to do nothing. So Orbital has the setting instead:

- The command is not in Orbital's list, live or remembered.
- While it is typed in a session, the hint row says it will not be sent. Sent,
  it goes nowhere: a reply says it works only in the Claude CLI and opens
  Settings › Sessions. A session's own window has no Settings, so there the
  reply only names the place. What is attached stays attached.
- The server refuses it as a message (`local_command`), for a client that
  sends it anyway.
- A new session's first prompt is not checked, as with `/mcp`.

A size saved by the command in the terminal is respected under `full`, as above.

## The message

One message in the map's notice slot, for an install that existed before this
change (the migration marks it). It says what Claude Code changed, that
Orbital keeps the full window, and that this uses up plan limits faster.

- **Keep full window**, or ×: nothing changes. The setting stays the default,
  so a size set in Claude Code later is still respected.
- **Use Claude Code's**: sets `claude`.
- **Choose…**: opens Settings › Sessions; the full window stays until changed.

Each ends it for good, and so does changing the setting while it shows. It does
not show once the setting is no longer `full`, or when the user has already
decided in Claude Code: a window in their settings, compacting by itself
switched off, or `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, `DISABLE_AUTO_COMPACT` or
`DISABLE_COMPACT` set. With several Claude profiles it stays away only when
that holds for all of them. A new install never sees it: it has no earlier
behaviour to compare with.

## The gauge

At the end of each turn the CLI also says which window it compacts against
(`rawMaxTokens`). It is kept on the session (`sessions.compact_window`, sent
as `compactWindow`), and `contextWindowFor` prefers it to the model's window.
The arc, the header and the thresholds then measure how close the session is
to compacting. With the full window nothing looks different.

It is forgotten when the session's model changes, and for every session when
the setting does; the model's window stands in until the next turn ends. A
session running through a change of the setting is measured against its old
window until the first turn after it is resumed.

Compaction itself comes about 33k tokens before that window, a reserve the CLI
keeps; the gauge shows the window, as `/context` does.

## Scope

- **Who it is for:** everyone running long Claude sessions.
- **Where it lives:** on by default. It restores what an update of something
  else took away (`why-orbital`: an update changes nothing you did not choose).
- **What someone notices after updating:** the message, later compactions, and,
  where a smaller window is in force, a fuller gauge for the same context.
  `/autocompact` is gone from the command list.
- **What can be set:** the window.

Not built: watching the CLI's other defaults for changes, changing the window
of a running session, and a window per model.

## Phone

The gauge reaches the phone through `contextWindowFor` and the session's
`compactWindow`; an older Mac does not send it and the phone reads the
model's window as before. The setting and the message stay on the computer:
it is set once, and the message is about the computer's Claude Code.
`/autocompact` on the phone is answered in the composer's line, which points to
the computer's Settings. A Mac from before the setting, known by the missing
`compactWindow`, still gets the command, from the phone and from another
computer of its group.

## Design

No new design: the notice, the settings row and the select are existing
components.
