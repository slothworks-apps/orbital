---
id: session-notes-live-in-a-table-not-markdown-files
title: Session notes live in a table in Orbital's database, not in markdown files
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-12-session-notes-design
  - why-orbital
tags:
  - session-notes
---
# Session notes live in a table in Orbital's database, not in markdown files

## Context

Session notes (`2026-12-12-session-notes-design`) need somewhere to live.
The design proposed one plain markdown file per session, next to its
transcript, so that nothing is locked into Orbital ("Nothing locks you in"
in `why-orbital.md`).

The notes also have to support these operations:

- deletion by the user with unlimited Undo,
- a copy for a fork, handoff or Clear,
- a count on every session,
- edits by the agent while the user deletes on another device.

The transcript cannot hold them on its own. It has no record of a deletion
made in the UI, and a rewind takes tool calls back, while notes must outlive
a rewind.

## Decision

- Notes are rows in Orbital's SQLite database (`session_notes`), keyed by
  session and note id, with `deleted_at` for a user's deletion.
- Nothing is written into the CLI's `~/.claude`. That folder belongs to the
  CLI, and its format is not ours to extend.

## Why this does not lock anyone in

Every note's content is also in the CLI transcript, as the input of its
`notes_add` or `notes_update` call. Someone who leaves Orbital keeps what the
agent wrote. Copy gives any note as markdown.

The table adds only what Orbital itself did: the user's deletions and the
copies made on fork and Clear.

## Consequences

- Delete, restore, copy and count are single statements, atomic, with no file
  locking or parsing.
- Notes are not readable as files outside Orbital. If that turns out to
  matter, an export can write them out without changing where they live.
