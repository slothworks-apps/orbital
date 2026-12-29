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

It is written after every turn that took something and when the session ends, each time
from the whole conversation (`KeptSessionStats`).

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
