---
id: a-large-transcript-still-holds-the-server-after-a-write
title: A large transcript still holds the server after a write
status: backlog
type: fix
domain: server
related:
  - opening-a-session-with-many-subagents-stalls-the-server
  - an-open-gallery-rereads-the-whole-session-on-every-message
tags:
  - performance
  - transcript
---
# A large transcript still holds the server after a write

## What happens

The server has one thread, and these steps run on it without a break.
Measured on a session with a 265 MB transcript and 219 subagents (1.7 GB):

| step | held for |
|---|---|
| parsing the transcript again after any write to it | about 1 s (4 ms per MB; 0.13 s at 33 MB) |
| the longest step of the first media request after a start | 2.3 s |
| the longest step of the first media request after a write | 2.5 s |
| `GET /walkthrough/summary`, which reads every subagent file whole | 14 to 25 s |

Everything else the server answers waits meanwhile, other sessions included.
The parsed form is kept for `TRANSCRIPT_CACHE_SESSIONS` sessions, so moving
between more of them than that pays the parse again without any write. The
summary is asked for only with the Walkthrough experiment on.

## Why it is not fixed now

The stall that came back on every switch is fixed
([[opening-a-session-with-many-subagents-stalls-the-server]]), and while a
transcript is read the panel shows a preview or a loader. What is left needs
a change to how transcripts are read, and shows only on very large ones.

## What a fix would do

- Parse only what was appended: keep the parsed entries with the byte offset
  they reach, and read on from there while the file only grew. A file that
  shrank or was replaced is read whole, as now.
- Or parse in a worker thread, so a long parse holds nobody else.
- Give the walkthrough summary the slices `sessionMedia` has, and a cache
  under each subagent file's stamp.
