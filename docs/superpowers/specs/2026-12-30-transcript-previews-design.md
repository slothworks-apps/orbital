---
id: 2026-12-30-transcript-previews-design
title: Transcript previews
type: spec
status: done
domain: web
related:
  - opening-a-session-with-many-subagents-stalls-the-server
  - a-reopened-session-shows-the-transcript-it-was-left-with
tags:
  - web
  - transcript
  - settings
  - performance
---
# Transcript previews

Going back to a session shows what it showed when it was left, at once, while
its transcript is read again. Reading takes up to about a second on the
largest sessions, and the panel used to be empty for that long.

## Behaviour

- Leaving a session keeps its last 100 messages in memory, without a row that
  was still streaming or a sent turn not echoed yet. A restart starts with none.
- Coming back draws them until the fetched page lands, which replaces them
  whole. Messages that arrive live in between are drawn after them.
- When the read fails, the preview stays, with a line between it and what
  arrived live that says the newest messages could not be read, or why.
- Older messages are not paged in from a preview, and a rewind offers no
  message in one: it counts and cuts the seated history.
- The history landing does not play as new messages arriving.
- The session left longest ago goes first when the limit is reached.
- With nothing to draw, the panel shows the orbiting moon (`MoonLoader`),
  which appears after `LOADER_DELAY_MS`, counted anew for each session. A read that fails takes it away.

## Why a store of its own

A transcript kept in `transcripts` after its session was left went stale, and
replies went missing from the open panel
([[a-reopened-session-shows-the-transcript-it-was-left-with]]). So a preview
is held apart, in `transcriptPreviews`. Only the transcript's drawing reads
it, and nothing merges it with what was fetched.

## Setting

Settings → General → Sessions kept ready: Off, 5, 10, 20 or 50, 10 by default
(`transcript_previews`). Lowering it lets the rest go at once. It belongs to
the device and is not shared with the group, since the memory is that
device's. The answers measured for one page were 1 to 700 kB.

## Scope

- For everyone who runs more than one session; on by default.
- After updating, returning to a session no longer starts from an empty panel.
- The number can be set, and the previews turned off.

## Phone

Left out on purpose: the phone keeps its own copies of transcripts on disk
(`web/src/mobile/cacheWriter.ts`). `configureTranscriptPreviews(false)` turns
previews off there, and its session screen does not use the loader.
