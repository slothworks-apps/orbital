---
id: a-standing-agent-works-in-rounds
title: A standing agent works in rounds, each a fresh session that Orbital ends
status: in-force
type: adr
domain: sessions
related:
  - 2027-01-02-standing-agents-design
  - a-session-ends-only-when-the-user-ends-it
tags:
  - standing-agents
  - runner
---
# A standing agent works in rounds

## Context

A standing agent ([[2027-01-02-standing-agents-design]]) wakes by itself,
some all day. It has to remember what it learned and what waits for the
user, and nobody is there to answer while it works.

## Decision

- **Each round is a fresh session.** What the agent keeps, its lessons, open
  matters and record, is Orbital's data and goes into the round's start.
  One conversation that goes on for ever would be compacted again and again,
  cost more with every round, and carry one wrong turn into all the later
  ones.
- **Orbital ends a round.** [[a-session-ends-only-when-the-user-ends-it]]
  protects the sessions the user started. A round is never shown as one of
  them, and its conversation stays readable from the record.
- **Nothing waits inside a round.** What needs the user is kept beside it
  and the round goes on. The answer reaches the next one.
- **A yes is for one call.** It lets through that call with that input,
  once, and never widens what the agent may do.

## Consequences

- What a round does not write down is gone.
- An answer takes effect with the next round, not in the one that asked.
- The record and the lessons are Orbital's own data, outside the
  conversations the CLI keeps.
