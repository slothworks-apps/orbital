---
id: a-terminal-session-of-another-provider-keeps-its-providers-id
title: "A terminal session of another provider keeps its provider's id"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - codex-terminal-sessions-are-watched-by-their-files
  - 2026-10-21-take-over-terminal-session-design
tags:
  - sessions
  - server
  - codex
---
# A terminal session of another provider keeps its provider's id

## Decision

A session found in another provider's programs is indexed under the provider's own id, as
Claude's are. One that Orbital started has an id of Orbital's, and is recognised by
`provider_session_id`.

It is taken over only once it is closed. Orbital asks the provider again at that moment, and
refuses with `still_open` while a program has it.

## Ruled out

- **An id of Orbital's for each.** A session that is found again after its row was swept would
  come back as a new one, without its tags and its place in the trash.
- **Ending the other program, as for Claude Code.** Orbital knows that a thread is held, not
  by which window. The holder can be a background server with other sessions in it, or an editor.
- **Taking it over while it is open.** Codex refuses a second writer, so the session would be
  Orbital's and not start.

## Consequence

- A thread closed in the terminal is held for about a minute more, so a take over right after
  it is refused. The sentence says to close it there first.
- A session of a removed profile is found again when a profile has its directory.
