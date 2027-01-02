---
id: a-codex-member-is-kept-to-its-paths-by-its-sandbox
title: A Codex member of a crew is kept to its paths by Codex's own sandbox
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-crew-design
  - crew-members-share-a-worktree-by-territory
  - a-permission-mode-is-the-providers-own-word
tags:
  - crew
  - codex
  - runner
---
# A Codex member of a crew is kept to its paths by Codex's own sandbox

## Context

A crew ([[2026-12-29-crew-design]]) gives each member a territory. With
Claude, Orbital is asked before every edit and refuses one outside it
([[crew-members-share-a-worktree-by-territory]]). Codex asks nobody about an
edit its sandbox allows, so Codex could not be a member.

## Decision

- **The territory is a permission profile of the member's own**, sent with
  its thread: everything can be read, and only the paths of its assignment
  written. Codex holds its commands to it as well, which Orbital cannot do
  with Claude. The user's own Codex configuration is not touched.
- **The profile holds for one process.** When an assignment is over the
  process ends, and the next one starts with the new paths in the same
  conversation.
- **Until the process is gone the paths stay taken**, whatever the member
  reported: nobody else is given them, and the lead does not write there.
- The profile's name is new for each process, and the folders Codex says it
  left open are compared with the ones asked for: Codex adds a project's own
  configuration to a profile it can name. Otherwise the member is not started.
- A path that goes through a link is refused. A member could make one where its
  paths are to be, and would be let in wherever it leads.
- A request to write outside the paths is declined without asking the user.
- **Codex does not lead yet.** A lead has to stay out of the paths its
  members hold at the moment, and those change while its process runs.

## Ruled out

- **Codex only as a reader, or in a worktree of its own.** Safe without any
  of this, and it would have left out most of what a member does.
- **Telling it its paths and trusting it.** Two members would overwrite each
  other, and nobody would know.
- **Codex's hooks**, asked before each tool. They cover the editing tool
  only, and are the user's to trust and configure.

## Consequences

- Paths on Codex are whole folders and files. `src/*.ts` is refused.
- A Codex member cannot hand a part of its shared paths to a member of its
  own, for they cannot be taken from it meanwhile.
- Git's own directory stays closed: a member that commits in its own
  worktree asks the user for it.
