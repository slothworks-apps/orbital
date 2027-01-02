---
id: an-agent-cannot-answer-for-its-own-harness
title: An agent cannot answer for its own harness
type: adr
status: in-force
domain: sessions
related:
  - 2027-01-02-a-session-offers-a-harness-design
  - 2026-10-13-orbital-controls-itself-design
  - an-orbital-session-drives-orbital-through-a-catalog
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
options, resume, remove, carry it to or from another session, and answering a card it asked the user with, which a helper
of the session could otherwise do. Attaching goes through `harness_start`, which asks the user
unless the template says otherwise.

The card that asks whether a harness may start is answered by the user only:
no session answers it, not even another one. A gate the user took from the
reviewer stays theirs when a session reopens the step.

Only the user lets a template start without asking. A template an agent
creates, copies or changes is named to no session and started by none until the
user saves it: what they agreed to is no longer what it says, and its words
would reach every session of the project. What an agent fills into a verify
command is asked about too, with the command on the card.

Another session's harness an agent may still look after: that is the user
asking one session about another.

## Consequences

- "Remove the harness" said to the session itself no longer works; the user
  removes it in the panel.
- The rule holds for requests the session's tools make. A session that runs
  commands freely could still read the API token and pose as the user, as it
  could for every other route.
