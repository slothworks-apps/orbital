---
id: codex-usage-is-read-from-its-thread-files
title: What a Codex session used is read from its thread's files
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - codex-is-asked-for-its-own-history
tags:
  - stats
  - server
  - codex
---
# What a Codex session used is read from its thread's files

## Decision

The tokens of each answer come from the files Codex writes its threads to, while a
session runs and after it. Rows of the conversation still come from `codex app-server`
([[codex-is-asked-for-its-own-history]]). This is an exception to it, for numbers alone.

A subagent's and the reviewer's files count to the session that started them.

## Ruled out

- **What the app-server says during a turn.** It says nothing of a thread that is over,
  so a session that ran while Orbital was off, or in a terminal, would have no numbers.
- **Live from the app-server, the rest from files.** Two sources that count differently:
  a restart would change the stats.
- **Counting ourselves into the database.** The same gap for what Orbital did not see.

## Consequence

- The files are undocumented. Where a new Codex writes them otherwise, the usage is
  unknown (`null`), never zero, and conversations stay readable.
- The numbers do not need an installed Codex.
- Old files are compressed; Node has to know zstd.
