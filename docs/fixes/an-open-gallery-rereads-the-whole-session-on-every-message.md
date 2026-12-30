---
id: an-open-gallery-rereads-the-whole-session-on-every-message
title: An open media gallery rereads the whole session on every message
status: backlog
type: fix
domain: web
related:
  - opening-a-session-with-many-subagents-stalls-the-server
  - a-large-transcript-still-holds-the-server-after-a-write
  - 2026-10-13-session-media-more-design
  - 2026-10-09-session-media-design
tags:
  - images
  - performance
---
# An open media gallery rereads the whole session on every message

## What happens

While a session's glance popover or gallery is open, every settled message
asks `GET /api/sessions/:id/media` again (`useSessionMedia` with `watching`).
Each request:

- walks the whole presented transcript for candidates (`mediaCandidates`),
  now including every `Bash` command's text, scanned for image paths;
- `stat`s every `agent` and `written` candidate (`locateItem`);
- lists the subagents directory and reads and parses every `agent-*.meta.json`
  (`subagentFiles`) before the stamped cache can say which subagents moved.

The same walk was there before subagent and written media; it now has more
candidates. On a long session with many subagents and a busy agent this is
work proportional to the whole session, done once per message.

## Why it is not fixed now

Requests are coalesced (`useMedia.load`: one in flight per session, one
queued), and it only runs while the gallery or popover is open. The large
cost, asking for the session's directories once per path, is gone: with
everything cached, a session with 1,355 image paths and 219 subagents
answers in 0.12 s ([[opening-a-session-with-many-subagents-stalls-the-server]]).
After a write the transcript is parsed whole again first, which is
[[a-large-transcript-still-holds-the-server-after-a-write]].

## What a fix would do

- Cache the main transcript's candidates under its file stamp, as
  `SubagentMedia` does for each subagent, so only `stat`s run per request.
- Stamp the subagents directory and skip `subagentFiles` when it has not
  changed; or keep each meta's `toolUseId` under the meta's own stamp.
