---
id: 2027-01-02-a-crew-keeps-its-members-small-design
title: A crew keeps its members' conversations small
type: spec
status: done
domain: sessions
related:
  - 2026-12-29-crew-design
  - 2026-12-30-auto-compact-window-design
tags:
  - crew
  - cost
---
# A crew keeps its members' conversations small

## What a crew costs

Measured on one real crew, a lead and 11 members with 39 assignments, from the
usage in their transcripts (weighted as the API prices it: cache read 0.1,
cache write 1.25 or 2, output 5):

- Members are 83 % of it, the lead 17 %.
- About 57 % is reading conversations again with every step, and another 15 %
  members reading theirs whole after they had waited for longer than the cache
  lasts.
- Assignments and reports, some 1,200 and 1,700 characters each, are 1 to 2 %.

So a terser way to write to each other saves nothing worth having. Smaller
conversations do. The same steps with members compacting sooner:

| members compact at | saved of the whole crew | compactions |
|---|---|---|
| 300k | 27 % | 13 |
| 200k | 34 % | 24 |
| 150k | 38 % | 37 |
| 100k | 37 % | 68 |

It is a calculation on one crew, not a comparison of two runs. What a summary
loses and a member looks up again is not in it.

## What changes

- **Members compact at 200k tokens** (`memberWindow` of a crew and of a
  template; 200k, 400k or the full window). Where the user's own is sooner,
  in Orbital or in Claude Code's settings, theirs holds. It is read as a member's process starts.
- **The lead's conversation is the user's** and goes by their setting.
- **A new member for unrelated work**, while there is room: the lead is told
  so, and a member that hands out work too. A member goes on only with what follows from its own work.
- Changing only the window tells the lead nothing and costs no turn.
- A member on Codex compacts as Codex decides.

## Ruled out

- **A protocol or a shorthand between sessions.** 1 to 2 % at most.
- **Handing reports to the lead in bundles.** The whole lead is 17 %.
- **The lead compacting sooner too**, another 10 %: it would forget parts of
  the talk with the user.

## To be checked

The next real crew is measured the same way and compared with this one. If
members redo work after a summary, the default goes up.

## Scope

- For: who uses crews. Lives with them, Experimental.
- Someone updating notices: members of crews they already have compact sooner.
- Can be set: per crew and per template.

## Phone

It reaches the phone's crews as they are. The phone does not show or change
the value; a change of a crew made there keeps it.
