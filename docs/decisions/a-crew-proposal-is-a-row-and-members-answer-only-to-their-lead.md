---
id: a-crew-proposal-is-a-row-and-members-answer-only-to-their-lead
title: A crew proposal is a row, and a member is reached only through its lead
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-crew-design
  - a-crew-is-a-tree-of-sessions-with-one-contact
tags:
  - crew
  - api
  - runner
---
# A crew proposal is a row, and a member is reached only through its lead

## Context

A crew starts with a proposal the user may answer hours later, and its
members are ordinary sessions in the database, with every route a session
has. The user talks only to the lead
([[a-crew-is-a-tree-of-sessions-with-one-contact]]), and a client that is
older than crews knows nothing of that rule.

## Decision

- **A proposal is a row in the database.** `crew_propose` returns at once
  and the lead's turn ends. The user's answer reaches the lead as a
  message.
- **A crew exists only after an approval or a picked template**, and is
  named by its lead's session id.
- **A member is reached through routes under its lead.** A member's own
  routes that change something answer `409 crew_member`. Lists and frames
  of sessions leave members out.

## Ruled out

- **Parking the tool call until the user answers**, as a permission request
  does. It holds a turn open, and a restart or an interrupt loses it.
- **An id of its own for a crew.** The lead is the only way in, so a second
  id would name the same thing twice.
- **Hiding a member's controls in the client only.** An older client,
  another device or an agent would still write to it.

## Consequences

- Restarting Orbital keeps a proposal open.
- A new route that changes a session is closed for members until the crew
  forwards it.
- With Crew switched off the guard is off too, and members are ordinary
  sessions.
