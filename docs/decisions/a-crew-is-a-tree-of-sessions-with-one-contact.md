---
id: a-crew-is-a-tree-of-sessions-with-one-contact
title: A crew is a tree of sessions, and the user talks only to its lead
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-crew-design
  - 2026-09-30-session-harness-design
  - a-subagents-question-is-refused-not-relayed
tags:
  - crew
  - runner
---
# A crew is a tree of sessions, and the user talks only to its lead

## Context

A crew ([[2026-12-29-crew-design]]) needs an answer to what its members
are, who may talk to whom, and whom the user talks to.

## Decision

- **Members are Orbital sessions.** Each has its own long context, model
  and possibly its own worktree, and can be read like any session. A
  member may have members of its own, one level down, and any session in
  the crew may use subagents.
- **Work travels only between parent and child.** Siblings do not write to
  each other and nothing skips a level. A shared board, kept by Orbital,
  lets them see each other's assignments.
- **The user writes only to the lead.** Members can be read and stopped.
  Questions go up through the lead; permission requests go to the user,
  shown at the lead.

## Ruled out

- **Only the lead may have members.** The first draft held to it to keep
  the cost down. How deep to go is the user's to decide: they approve which
  roles may start their own members, and the crew's limit counts all of
  them.
- **Members as subagents.** Cheapest, and their results return by
  themselves, but they exist only inside one session and already work.
- **The CLI's agent teams.** Experimental, not shown by Orbital today, and
  every change to them would be a change to ours.
- **Everyone talks to everyone, or allowed pairs.** Members could debate
  without end, and nobody would own an assignment.
- **Writing to a member**, even as a setting. The user would again have to
  remember which session wants what, which is what a crew removes. It
  would also change work behind the lead's back.
- **The lead answers permission requests.** A model would approve another
  model's actions in the user's name.

## Consequences

- The parent is a bottleneck: a reviewer's findings reach the author
  through the lead and fill its context. Reports therefore stay short and
  point to files.
- The harness spec ruled out a session per step, because each step leans
  on the context of the last. That still holds: roles in a crew divide
  work by the context it needs, not by steps, and a harness stays with the
  lead.
