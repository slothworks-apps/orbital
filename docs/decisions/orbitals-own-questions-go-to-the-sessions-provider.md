---
id: orbitals-own-questions-go-to-the-sessions-provider
title: Orbital's own questions about a session go to its provider
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-history-and-account-design
  - a-provider-is-a-driver-under-one-runner
  - helper-queries-run-under-the-sessions-account
tags:
  - sessions
  - server
  - providers
  - privacy
---
# Orbital's own questions about a session go to its provider

Orbital asks a model for titles, handoffs, narration, reviews and names of worktrees.

## Decision

Such a question goes to the provider the session runs on, under the session's profile, as
it already does among Claude's accounts ([[helper-queries-run-under-the-sessions-account]]).
What is in a conversation never reaches another provider by Orbital's own doing. A driver
offers it as `helperQuery`; where it cannot, the feature is missing for its sessions.

On Codex the question gets a process and an ephemeral thread of its own, in the
read-only sandbox, with every tool and MCP server off.

## Ruled out

- **Claude for all.** Simplest, and already written. It would send one vendor's
  conversations to the other without anybody having asked for it, and would need a
  Claude login to title a Codex session.
- **A turn in the session itself.** It would stand in the conversation and fill its
  context.
- **The process that reads the history.** Killing a question that takes too long would
  take the reader with it.

## Consequence

- The questions count against the plan of the session's provider.
- Codex has no one switch for "no tools": they are switched off by name, so a tool a new
  Codex adds is on until it is listed in `helper.ts`. The sandbox holds regardless.
- A handoff written for a session on another provider is the user's own doing, and is
  still written by the provider of the conversation it is about.
