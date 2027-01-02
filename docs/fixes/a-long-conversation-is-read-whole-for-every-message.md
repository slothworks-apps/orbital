---
id: a-long-conversation-is-read-whole-for-every-message
title: A long conversation is read whole for every new message
type: fix
status: done
domain: server
related:
  - the-server-runs-out-of-memory-on-a-session-with-many-subagents
  - transcript-pages-older-history-on-scroll
tags:
  - transcript
  - performance
  - mobile
---
# A long conversation is read whole for every new message

## What happened

Opening a session with a transcript of 300 to 770 MB took 1.1 to 3.8 s, and
so did the next page of history whenever the session had written something
meanwhile. Every other request waited with it, on every device.

## Why

The parsed transcript was cached under
the file's size and time, so one new message meant reading it all again, in
one go on the server's only thread. Nearly all of it is images, which the
CLI writes twice, and its own request logs.

## The fix

- `TranscriptReader` remembers where it stopped and reads only what was
  appended. A file that was cut or written anew is read from its start. It
  holds an entry's images as their refs in the image store, and leaves out the
  request logs and the second copy of each result.
- The first read goes in parts of 8 MB and lets other requests in between.
- The image store drops its oldest files past its cap. Reading the file whole
  used to bring them back by accident; now a page that names a dropped one has
  the transcript read whole, at most every ten minutes.

Measured on four real transcripts, with the same messages as before in all:

| transcript | read whole | after a new message | longest hold of the thread |
|---|---|---|---|
| 769 MB | 1002 ms | 29 ms | 24 ms |
| 537 MB | 829 ms | 49 ms | 29 ms |
| 456 MB | 643 ms | 32 ms | 26 ms |
| 97 MB | 143 ms | 9 ms | 15 ms |

## Phone

Reaches the phone through the route it already uses: a page comes sooner.
Nothing in the phone app changes.

## What is left

- `GET /api/sessions/:id` carries every background task a session ever had.
  On some sessions that is 250 to 610 kB, more than one relay frame, so the
  phone gets a 413 and shows only the subagents and tasks that run.
- The stats and the walkthrough still read a transcript whole on every write.
