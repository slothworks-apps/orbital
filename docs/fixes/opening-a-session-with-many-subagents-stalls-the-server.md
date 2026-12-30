---
id: opening-a-session-with-many-subagents-stalls-the-server
title: Opening a session with many subagents stalls the server
status: done
type: fix
domain: server
related:
  - an-open-gallery-rereads-the-whole-session-on-every-message
  - a-reopened-session-shows-the-transcript-it-was-left-with
  - 2026-10-13-session-media-more-design
  - 2026-12-30-transcript-previews-design
tags:
  - images
  - performance
  - transcript
---
# Opening a session with many subagents stalls the server

## What happened

Switching between two sessions left the panel empty for seconds, on every
switch. Measured on a session with a 265 MB transcript, 219 subagents
(1.7 GB) and 1,355 image paths:

| request | before | after |
|---|---|---|
| `GET /media`, everything cached | about 13.7 s | 0.12 s |
| `GET /media`, first after a start | about 32 s, nothing else answered | 15 s, other requests answered in between |

The before figures add up the parts timed on their own; the after figures
are of the route.

## Why

- To look at a path, the media list asks which directories the session worked
  in. That question opened every transcript file of the session, and it was
  asked once per path: 1,355 times 220 files. Nothing cached it.
- The server has one thread, so the messages of whichever session was opened
  next waited for it.
- The client asks for the media again on each return. The transcript is
  dropped when a session is left, so the page read on the way back looks like
  newly arrived messages, and `mediaArrived` finds an image among them.

## The fix

- `locateOnDisk` asks for the directories of a `cwd` once per request.
- `sessionMedia` and `SubagentMedia.read` let other requests in between
  slices of work.

The request on return stays: nothing listens to a session while it is away,
so it is what brings the list up to date.

## What is left

- A transcript is parsed whole again after every write to it, about 4 ms per
  MB: 0.13 s at 33 MB, 1 s at 265 MB. The parsed form is kept for
  `TRANSCRIPT_CACHE_SESSIONS` sessions, so a fourth one opened also pays it.
  Meanwhile the panel shows the session's preview or a loader
  ([[2026-12-30-transcript-previews-design]]).
- One step of the first media request still held the server for 2.3 s, and
  the first after a write for 2.5 s, on the session above.
- `GET /walkthrough/summary` reads every subagent file whole, 14 to 25 s on
  that session. It is asked for only with the Walkthrough experiment on.
