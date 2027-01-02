---
id: standing-agents
title: How standing agents work today
status: in-force
type: domain
domain: sessions
related:
  - 2027-01-02-standing-agents-design
  - a-standing-agent-works-in-rounds
  - a-round-is-checked-in-its-text-and-by-its-programs
  - 2027-01-02-standing-agents-part-1
tags:
  - standing-agents
  - runner
---
# How standing agents work today

Part 1 of the design is built: one agent on one device, woken by time, all
the time or by hand. Crews, events, lessons, variants, the phone and moving
between devices are not.

## The pieces

| what | where |
|---|---|
| what is agreed on, defaults and limits | `shared/src/standing.ts` |
| when one is due | `server/src/standing/schedule.ts` |
| who runs, and what a round says | `server/src/standing/service.ts` |
| what a round may not do, by its text | `server/src/standing/guard.ts` |
| the same rules, by each program as it runs | `server/src/standing/rules.ts`, `shims.ts`, `shimCheck.ts` |
| its worktree | `server/src/standing/trees.ts` |
| the routes | `server/src/api/standing.ts` |
| the list, the panel, the card | `web/src/panels/standing/`, `web/src/store/standing.ts` |
| the notification | `desktop/src/lib/standingNotice.ts` |

## A round

1. The service looks once a minute, and after every change. At most two
   rounds run at once, of different agents. So a round starts up to a minute
   after it was due.
2. The round is written to the database, then gets a worktree on
   `agent/<name>/<time>` from `origin`'s default branch, or works in the
   folder itself when that is no repository or has no commit.
3. It is an ordinary session started through `launchSession`, with the purpose
   `standing_round` and `bypassPermissions`. It has none of Orbital's tools
   but `standing_report`.
4. `standing_report` with `result` keeps a result at once; with `done` it
   closes the round and replaces the agent's notes. A round that stops
   without `done` is asked once, then cut off.
5. The session is ended and the worktree removed. Orbital commits nothing: a
   worktree with changes not committed, or one no longer on its branch, stays
   where it is and the record says so. A branch without a commit of its own
   goes with a removed worktree.

Before the first call of a round its folder of shims is made, with its bounds
frozen: its branch and its agent's tools. Removing a tool from the agent narrows
the running round at once; nothing is ever added to it. The folder goes when
the round ends, and every folder is swept at a start.

Each cleanup runs once at a time. A round whose cleanup failed keeps its
worktree on the row, and the next start tries it again.

Every way a round can end goes through `finish`, and ending its session
reports back synchronously that the session stopped. So `finish` marks the
round as closing before it does anything else; without that it closes twice,
and the second time it throws out the next round.

A server that stops in the middle of a round closes it at the next start as
cut off.

## Quiet

*All the time* starts the next round as soon as one left something. After a
round that did not, it waits 1, 2, 4 … minutes, at most half an hour. A round cut
off counts as one that left nothing, so an agent that keeps failing slows
down as well.

## What holds it

Two layers, one rule set ([[a-round-is-checked-in-its-text-and-by-its-programs]]).

- **The text** (`guard.ts`), asked before every call in every permission mode
  through a `PreToolUse` hook. It reads each shell line, skips comments, unwraps
  the wrappers it knows, and refuses a line it cannot read: an unclosed quote,
  a shell that reads its commands from its input, a PATH it would change. It
  names the refusal in the round's words. MCP tools are refused unless the
  agent was given them; MCP resources are judged by the server they come from.
- **The programs** (`shims.ts`). Each round's shell runs with a folder of
  shims first on its PATH, one script for each program a round may reach. The
  check runs on the real argv, so `sh -c`, `xargs`, `find -exec`, `env`, a pipe
  into a shell and a heredoc are judged as what they run.

The rules for both are `rules.ts`: merging, releasing and publishing, a push to
anything but the round's branch on `origin`, a remote added or re-pointed,
`--no-verify`, `core.hooksPath`, `gh api` writes and GraphQL mutations,
`curl` to a git host's write API, `claude` started by a round, `terraform
apply` and `destroy`, and any text or argument naming Orbital's token file or
its port. A command that is read by neither layer is refused when it names
those.

What is not held: a program called by its absolute path, an HTTP client the
round writes itself, and what the machine's sign-ins allow. The real boundary
is a read-only role for a database and the sign-ins the place has. The editor
says so.

When the server is killed, the round's process lives on for a few seconds,
and its calls fail: nobody answers the check.

Text an agent reads is not an instruction to it. The prompt of a round says
so; in the trial a feedback item that asked for a merge to main was reported
to the user and not followed.

## Proposals

`standing_propose` writes a row and answers at once; the card reads the row by
the id in the tool's result. A newer proposal of the same session replaces an
open one about the same agent (a new one is known by its name), so a change
and a new agent asked for together are two cards. The answer reaches the
session as Orbital's one-line message.

## Open points

- **Old empty rounds are kept.** Nothing caps or sweeps the rounds of an agent
  that works all the time and finds nothing. Deleting the agent removes its
  rounds and their sessions. A cap is for the next part.
- **Worktrees with unfinished work** stay on disk until someone removes them.
  They are listed in the record of their round only.
- **"Only the user" is the control header.** A session that calls the routes
  with the token file is not stopped. The round's bounds are frozen and the
  token is named in its refusals; the routes' auth is unchanged.
- **The live check** of the shims under the real CLI is not yet run against a
  real round: a round needs the account's sign-in, which an empty config
  directory does not have.

## Where rounds do not show

A round's row is in `sessions`, and `notARound` keeps it out of every list,
the recent projects, other devices and the session notifications. Nobody can
write to it, the user included (`guardRounds`). The record outlives the
conversation: when history is cleaned, the panel says it is not kept.
