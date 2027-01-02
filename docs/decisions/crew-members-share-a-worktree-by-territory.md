---
id: crew-members-share-a-worktree-by-territory
title: Crew members share one worktree and write each in its own territory
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-crew-design
  - a-crew-is-a-tree-of-sessions-with-one-contact
  - orbital-makes-the-worktree-and-names-its-branch
  - a-codex-member-is-kept-to-its-paths-by-its-sandbox
tags:
  - crew
  - runner
  - git
---
# Crew members share one worktree and write each in its own territory

## Context

Several members of a crew may write to one repository at the same time.
They must know where they work and must not overwrite each other, without
the crew being held to one way of working.

## Decision

- Every assignment names a **place** and a **territory**: paths it may
  write to. An assignment that only reads has none; one that writes in a
  shared worktree must have one. In its own worktree it may write anywhere.
- By default the place is the lead's worktree. The template or the lead
  can give an assignment **its own worktree** instead, which Orbital makes;
  the lead merges its branch.
- Orbital refuses an assignment whose territory overlaps an open one in
  the same worktree, and names the holder. A member can hand a part of its
  own territory to a member under it, and does not write there meanwhile.
- Orbital refuses an edit outside the territory, and names the holder if
  there is one. The check runs before the tool, in every permission mode,
  and covers a member's subagents. The lead is held to it too: it does not
  write into an open territory.
- A territory is free again when its assignment closes.
- In a shared worktree only the lead commits, because the git index is
  shared as well.

## Ruled out

- **A worktree for every member, always.** The cleanest separation, but
  each needs its own dependencies and every result a merge. It stays the
  better choice for large changes side by side.
- **One writer at a time.** No collisions, and no parallel work.
- **No default.** The lead would have to decide something it often has no
  reason to decide.

## Consequences

- A member on Codex is kept to its territory by Codex's sandbox instead, its
  commands too, and cannot hand a part of it on
  ([[a-codex-member-is-kept-to-its-paths-by-its-sandbox]]). For the others:
- **It is a guard, not a wall.** The check covers the editing tools. A
  shell command can write anywhere, so members are also told their
  territory in their instructions.
- In a shared worktree, tests and type checks see the unfinished work of
  the others. The lead runs the final check once the assignments are
  closed.
