---
id: an-agent-cannot-answer-for-its-own-harness
title: An agent cannot answer for its own harness
type: adr
status: in-force
domain: sessions
related:
  - 2027-01-02-a-session-offers-a-harness-design
  - 2026-10-13-orbital-controls-itself-design
tags:
  - harness
  - security
---
# An agent cannot answer for its own harness

## Context

A session can call Orbital's own operations. Among them were attaching a
harness to itself, approving its own gate, turning on the reviewer that
decides gates, and removing the harness. A gate is the place where the user
looks before the work goes on, so a session could pass it alone. A step's
verify command also runs without a permission prompt, so a template a session
wrote and started itself would run any command.

## Decision

The server refuses a session these on itself: attach, approve, change the
options, remove, and answering a card it asked the user with, which a helper
of the session could otherwise do. Attaching goes through `harness_start`, which asks the user
unless the template says otherwise.

Only the user lets a template start without asking. A template an agent
creates, copies or changes asks again, because what the user agreed to is no
longer what it says.

Another session's harness an agent may still look after: that is the user
asking one session about another.

## Consequences

- "Remove the harness" said to the session itself no longer works; the user
  removes it in the panel.
- The rule holds for requests the session's tools make. A session that runs
  commands freely could still read the API token and pose as the user, as it
  could for every other route.
