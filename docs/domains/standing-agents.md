---
id: standing-agents
title: How standing agents work today
status: in-force
type: domain
domain: sessions
related:
  - 2027-01-02-standing-agents-design
  - a-standing-agent-works-in-rounds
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
| what a round may not do | `server/src/standing/guard.ts` |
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
5. The session is ended and the worktree removed. What was not committed is
   committed on the branch first. A branch without a commit of its own goes.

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

`guard.ts` is asked before every call, in every permission mode, through a
`PreToolUse` hook. It reads shell lines and refuses merging, releasing,
publishing, and a push to anything but the round's own branch, which has to be
named. MCP tools are refused unless the agent was given them. It catches
what an agent would plainly write, not a script that hides it: the boundary
is what the computer is signed in to. When the server is killed, the round's
process lives on for a few seconds, and its calls fail: nobody answers the
check.

Text an agent reads is not an instruction to it. The prompt of a round says
so; in the trial a feedback item that asked for a merge to main was reported
to the user and not followed.

## Proposals

`standing_propose` writes a row and answers at once; the card reads the row by
the id in the tool's result. A newer proposal of the same session replaces an
open one about the same agent (a new one is known by its name), so a change
and a new agent asked for together are two cards. The answer reaches the
session as Orbital's one-line message.

## Where rounds do not show

A round's row is in `sessions`, and `notARound` keeps it out of every list,
the recent projects, other devices and the session notifications. Nobody can
write to it, the user included (`guardRounds`). The record outlives the
conversation: when history is cleaned, the panel says it is not kept.
