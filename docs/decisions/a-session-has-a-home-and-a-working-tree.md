---
id: a-session-has-a-home-and-a-working-tree
title: A session has a home and a working tree
type: adr
status: in-force
domain: sessions
related:
  - 2026-10-07-live-working-tree-design
  - git-location-is-ambient-not-recorded
  - orbital-makes-the-worktree-and-names-its-branch
  - 2026-12-08-move-a-session-to-another-folder-design
tags:
  - git
  - worktree
  - sessions
---

# A session has a home and a working tree

## The problem

A session's `cwd` is the first `cwd` its transcript records. After
`EnterWorktree` the transcript moves to `<repo>/.claude/worktrees/<name>`,
and its subagents can run in worktrees of their own. The header and the
file viewer read the first `cwd`, so they describe the main checkout while
the work happens somewhere else.

## The decision

The session keeps two places:

- **The home** is `cwd`, as today. It decides the project, the map cluster,
  the tags and the title fallback, and nothing the CLI does moves it. Only
  a relocation does (see the amendment below).
- **The working tree** is the working-tree root of the last `cwd` in the
  transcript, kept in memory and never written to the database. The git
  location, the branch status, the IDE lookup, `@` completion and the
  header's path follow it.

Subagents get the same reading from their own transcripts. Only running
subagents count in the header.

## What was ruled out

- **Overwriting `cwd` with the latest one.** It is simpler, but a session
  would jump to another project on the map when it enters a worktree, and
  its tags and grouping would follow a temporary directory.
- **Reading the location from the SDK's events.** That works only for the
  sessions Orbital spawns. Sessions started in the terminal write the same
  transcript, so the transcript is the one source that covers both.
- **Storing the working tree in a column.** It is live state, like
  `status`. A restart rebuilds it from the first read of the transcript
  ([[git-location-is-ambient-not-recorded]]).

## Consequences

- **A session Orbital launches into a worktree has the worktree as its
  home** ([[orbital-makes-the-worktree-and-names-its-branch]]). The launch
  makes `<repo>/.claude/worktrees/<leaf>` before the session starts, and its
  `cwd` is that path, or the same subdirectory inside it. Home and working
  tree are then the same tree from the first turn. The project, the tags and
  the map follow the worktree path: tag rules are unanchored, so a rule for
  the repository still matches it. New Session's recent directories show the
  repository root instead of the worktree. Once the worktree is removed, the
  home is a missing directory, and resuming the session goes through the
  missing-directory flow.

## Amendment 2026-12-08: a relocation moves the home

[[2026-12-08-move-a-session-to-another-folder-design]] lets the user, or
the agent through `move_session`, move a session to another folder — when
its folder is gone, or to leave a worktree for the main checkout. The CLI
cannot do that itself: a `cd` out of the folder it was started in is reset.
So Orbital stops the process and the next message resumes the same
conversation with another `cwd`; the CLI keeps appending to the same
transcript file.

- **The home moves only by a relocation.** The move writes the new folder
  to the row's `cwd`, and the transcript's length beside it
  (`relocated_offset`). From then on the indexer keeps that `cwd` instead
  of rewriting it from the transcript's first one.
- **A relocation outranks the transcript's older last `cwd`.** Until the
  first turn in the new folder records a `cwd`, the transcript's last one
  still names the old folder. The working tree reads only the entries
  written after `relocated_offset`, so the header shows the new folder at
  once; a later turn that goes elsewhere counts again, as before.

The working tree itself is still not stored: the offset records the move,
not where the session works.
