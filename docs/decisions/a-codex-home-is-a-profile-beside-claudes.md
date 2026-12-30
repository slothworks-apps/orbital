---
id: a-codex-home-is-a-profile-beside-claudes
title: "A Codex home is a profile beside Claude's"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - claude-directories-are-contexts-in-one-server
tags:
  - sessions
  - server
  - codex
---
# A Codex home is a profile beside Claude's

## Decision

A profile of another provider is a row of `claude_dirs` with that `provider`: a directory with
a login of its own. `sessions.claude_dir_id` names it, as for Claude.

- The column was there already, so nothing is migrated.
- Each provider has a default profile and a last used one. Claude's keep their settings.
- The first profile is made when the provider is switched on, at the directory its program
  uses by itself. It takes in the sessions that had no profile.
- A provider that is switched off has no profiles in any list. The rows stay.
- A session asked to run in a profile of another provider runs in its own provider's default.

## Ruled out

- **A table of its own.** Limits, logins, stats, the filter by profile and the sessions' rows
  all go by the id of a directory. Two kinds of ids would need telling apart in each.
- **One default for all.** It could be of a provider the session does not run on.
- **No profile until somebody adds one.** Sessions, limits and the login would then need a
  path without a profile, for the most common case.

## Consequence

- The names `claude_dirs`, `claudeDirId` and `/api/claude-dirs` are wider than they say. They
  are in the API older phones use, so they stay.
- An older phone or device gets the profiles of Claude only.
- A path names a directory whose program settings Codex then follows, commands among them. So a
  Codex profile is added or moved only on the device itself, and never by an agent.
