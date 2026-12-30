---
id: an-older-client-gets-the-name-and-the-state
title: A client older than providers gets a session's name and state, and one message to update
type: adr
status: in-force
domain: remote
related:
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-more-than-one-ai-provider-design
tags:
  - remote
  - mobile
  - providers
---
# A client older than providers gets a session's name and state, and one message to update

Phones and devices already out there take every session for Claude's. They would
draw a Codex conversation wrongly and offer modes, models and approvals that mean
something else there.

## Decision

- A client that knows of providers says so in its hello, with the capability
  `providers`. The server goes by that, not by a version number.
- To one that does not, the serving side of the channel (`OutdatedClient`) sends a
  session of another provider as what it can already draw: a read-only session with
  its name and state, no pending decision and no capabilities. A session that waits for
  the user is sent as standing at a gate, the one state of that kind that brings
  nothing to answer.
- Its conversation is one message that says to update. No frame of the real one is
  sent.
- Every request that would change something is refused with 422 `client_too_old` and
  the same sentence. For a phone the sentence is in `error` and the code in `code`:
  those out there print `error` as it is.
- A provider that a newer client does not know either is that client's to say:
  the session carries `provider` and `providerName`, and the client compares.

## Ruled out

- **Leaving the session out.** The user would look for it, or start it a second
  time.
- **Refusing the connection.** Everything about Claude's sessions still works.

## Consequence

- A field added to a session that such a client could act on has to be emptied in
  `nameAndState` too.
