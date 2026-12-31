---
id: a-message-is-lost-while-a-session-opens
title: A message published while a session opens is missing from the panel
status: done
type: fix
domain: web
related:
  - a-reply-is-in-the-transcript-file-but-not-in-the-open-panel
  - first-turn-can-outrun-the-ws-subscription
  - 2026-09-28-transcript-check-design
  - a-message-is-lost-while-a-transcript-reloads
tags:
  - websocket
  - transcript
---
# A message published while a session opens is missing from the panel

## What happened

The error log kept recording `transcript_gap`: the open panel lacked a
message its file had, and the transcript check reloaded it. In the record of
2026-12-30 19:49 a `tool_result` was missing, `heldCount` was 101 and the
server's last heartbeat, 15 s old, did not hold the socket on the session's
topic yet. So the panel held one page of 100 and one live message after it:
the session had been opened seconds before. The records of 2026-09-29 to
2026-10-05 have the same count.

## Why

`select()` asked for the history first. The subscription to `session:<id>`
was an effect in `App` and in the phone's session screen, so it went out
after a React commit. A message published after the server read the file and
before it heard the subscribe was in neither, and the hub keeps no backlog.

## The fix

- The store owns the selected session's subscription: `select()` opens it
  before it asks for the history, and the selection leaving closes it.
- A message that arrives both ways carries two ids and one entry `uuid`. The
  file's copy is kept, whichever comes first, so nothing shows twice.
- On the phone, a screen pushed over a session keeps it selected; leaving that
  screen for the list now lets go of the session and its topic.

Tests: `web/src/test/select-subscribes-first.test.ts`.

## What is left

- [[a-message-is-lost-while-a-transcript-reloads]]: the same loss on a reload.
- A gap can also mean the server was busy and the message is only late. Two
  records of the same day are of that kind: the topic's frames arrived
  together, 10 to 15 s after they were written, in a session with a 265 MB
  transcript.
