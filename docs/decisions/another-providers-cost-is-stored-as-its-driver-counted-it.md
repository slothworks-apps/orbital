---
id: another-providers-cost-is-stored-as-its-driver-counted-it
title: Another provider's cost is stored as its driver counted it
type: adr
status: in-force
domain: sessions
related:
  - codex-usage-is-read-from-its-thread-files
  - 2026-12-29-codex-history-and-account-design
  - 2026-12-29-codex-a-working-session-design
tags:
  - stats
  - server
  - codex
---
# Another provider's cost is stored as its driver counted it

## Decision

Claude's sessions are priced from their stored tokens at every read. A session of
another provider keeps the sum its driver gave (`session_stats.taken_cost`): the
session's part, its subagents' part, how much of both is an estimate, and how many
answers had a price and how many had none.

It is written each time from the whole conversation (`KeptSessionStats`), which costs
the more the longer it is. So a short conversation is counted after every turn, and one
past `STATS_LIVE_RECOMPUTE_TURNS` turns once in that many, as Claude's are; and either
when the session ends and when somebody opens its stats. A script's session is counted
once it is over, or has been silent for a while. A conversation the provider no longer
has keeps what was counted of it, as old as it is: when its profile is listed again, it is
asked for again.

`session_stats.counted_at` says when the conversation was read. A session that did
something later is counted again when the server starts or its profile is listed: turns
the cadence left for later when the server stopped, and those somebody had in a terminal
while Orbital was not running.

## Ruled out

- **Pricing at read, as for Claude.** The rules are the provider's own: a request with a
  long input costs more as a whole, so the summed tokens of a session have no price.
- **A row for every answer.** It would copy what Codex already keeps, for a sum.

## Consequence

- A change in a provider's price list reaches a session when it is next counted. To
  recount all, raise `STATS_VERSION`; that has Claude's transcripts read again too.
- What the money was spent on (input, cache, output) is not known, only the totals:
  `cost.split` is false.
- An answer without a price is never zero. The sum is then the least it can be.
