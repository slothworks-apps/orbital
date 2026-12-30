---
id: codex-terminal-sessions-are-watched-by-their-files
title: Codex sessions of a terminal are watched by their files
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - codex-is-asked-for-its-own-history
tags:
  - sessions
  - server
  - codex
---
# Codex sessions of a terminal are watched by their files

## Decision

Codex lists the threads (`thread/list`). Whether one is being worked in is read off its
files, without asking a process:

- **open:** its lock in `thread-writer-locks/` is held by a program. The file alone is
  not enough, as a killed Codex leaves it behind, so the system is asked who has it open
  (`lsof` on macOS, `/proc/locks` on Linux);
- **working:** open, and the last turn in its file has begun and not ended.

Changes come from watching both folders. macOS tells of writes to a file only once it is
closed, so the sessions known to be open are also looked at every 20 seconds, in the same
files, for how they stand and whether they grew: a turn can begin and end between two
looks. The end of a turn can show that much later. Whether one grew is compared with what
was last told of it, not with what was last read, so a look that fails loses nothing.

## Ruled out

- **Joining the background server the terminal's Codex runs.** It would know more, a
  waiting approval too. But it lets a thread go only once nobody has it, so Orbital would
  keep threads from being let go; and Orbital would be one more client of a session it
  only shows. Not tried.
- **Asking the app-server again and again.** Another process does not know what runs in
  the terminal, and calls the running turn interrupted.
- **The time of the last write.** A long command writes nothing, and would read as done.

## Consequence

- A session that waits for an approval in a terminal reads as working.
- A thread closed in the terminal stays open until Codex's background server lets it go,
  about a minute. Until then taking it over is refused, and the sentence says so.
- The names of the locks and marks are undocumented. Where they change, sessions read as
  closed; Codex itself still refuses a second writer.
