---
id: the-server-runs-out-of-memory-on-a-session-with-many-subagents
title: The server ran out of memory on a session with many subagents
status: done
type: fix
domain: server
related:
  - 2026-09-20-session-stats-design
  - subagents-in-transcripts
tags:
  - performance
  - transcript
  - stats
---
# The server ran out of memory on a session with many subagents

## What happened

The desktop app said the server had stopped and offered to restart it, several
times in an evening, and every session Orbital ran was interrupted. The crash
reports all had one stack: a timer, a promise, then V8 out of memory inside
`fs.readFileSync(path, 'utf8')`.

## Why

A write to a transcript indexes that session again, and its stats are counted
from the whole session each time: its transcript and every subagent's file
(`readSubagentEntries`). All of it was parsed and held at once. The session
that crashed had a 271 MB transcript and 458 subagent files, 1.8 GB together.

The JS heap in Electron ends at about 4 GB whatever memory the machine has.
Measured in the same Electron on that session, one pass peaked at 3.5 GB, so
it crashed whenever the server held enough besides it. The pass also held the
server's one thread for about 6 s, on every write.

Nothing in a release caused it: the session had grown to that size.

## The fix

- `readTranscriptFile` decodes a file line by line from its bytes, which are
  outside the JS heap, instead of from one string of the whole file.
- `forStats` keeps of a subagent's entry only what `computeStats` reads. What
  was said and what the tools returned is dropped as each line is parsed, and
  so are the request logs (`api-request-blob`) Claude Code writes to the same
  files, about 600 MB of the 1.8 GB here.
- A subagent file that has not changed is not read again
  (`SIDECHAIN_CACHE_SESSIONS`).

The stats come out the same.

## What is left

The stats are still counted on every write, though they are only read when the
Stats page or the session's stats row is on screen; a pass on this session now
takes about 0.3 s of the server's thread, nearly all of it the session's own
transcript, parsed whole. Counting at the end of a turn, or when somebody
looks, would save most of it. The walkthrough still reads every subagent file
whole.
