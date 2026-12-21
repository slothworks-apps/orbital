---
id: open-the-transcript-at-a-message-from-stats
title: Open the transcript at a message from the session stats list
type: idea
status: backlog
domain: stats
related:
  - 2026-12-21-session-stats-by-message-design
tags:
  - stats
  - transcript
---
# Open the transcript at a message from the session stats list

The session stats page lists the user's messages with their time and cost
(spec `2026-12-21-session-stats-by-message-design`). A row could open the
session with the transcript scrolled to that message, and a turn row to that
turn.

Left out of the spec because it is more than a link:

- the session URL has no way to name an entry; it would need a parameter
  beside `file` and `line` in `web/src/lib/sessionUrl.ts`, for example
  `?session=<id>&at=<entry uuid>`;
- the transcript already jumps to a message (`TranscriptView`'s `jumpTo`), but
  it is paged, so an early message of a long session has to be loaded first:
  older pages are read until the target is found;
- a target that is never found opens the session at the bottom, as usual.

The stats response already carries each prompt's and each turn's entry uuid,
so nothing is needed from the server.
