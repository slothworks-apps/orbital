---
id: codex-is-asked-for-its-own-history
title: Codex is asked for its own history
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - a-provider-is-a-driver-under-one-runner
  - codex-usage-is-read-from-its-thread-files
  - codex-terminal-sessions-are-watched-by-their-files
tags:
  - sessions
  - server
  - codex
---
# Codex is asked for its own history

## Decision

The rows of a Codex conversation come from `codex app-server`, a page of turns at
a time (`thread/turns/list`). A running session is asked in its own process. All
others are asked in one shared process per Codex directory, which starts with the
first question, ends after a rest, and opens no thread.

One function turns an item into rows, live and from the history, and a row's id is
the item's. So a conversation looks the same before and after it is opened again.

## Ruled out

- **Reading Codex's files.** A second undocumented format to follow, and it has
  already changed once, to a database beside the files. Two things Codex does not tell
  are read from them, and only those: what an answer used
  ([[codex-usage-is-read-from-its-thread-files]]) and whether a terminal works in a
  thread ([[codex-terminal-sessions-are-watched-by-their-files]]).
- **A copy of our own.** Works without Codex, but drifts from what Codex remembers,
  and holds nothing of conversations started elsewhere.
- **The shared process for running sessions too.** It answers, but calls the turn
  that is running interrupted.

## Consequence

- Without an installed Codex its conversations cannot be read.
- What Codex does not keep is gone when the conversation is read again: an answer
  cut off by an interrupt or by a message, and a command that was running when its
  turn was interrupted. A cut answer is marked while it is still on screen
  (`cutOff`).
- A page is counted in turns, and its cursor is Codex's own.
