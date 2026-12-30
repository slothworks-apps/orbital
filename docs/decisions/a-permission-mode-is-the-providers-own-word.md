---
id: a-permission-mode-is-the-providers-own-word
title: "A permission mode is the provider's own word, and an unknown one is the most careful"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-more-than-one-ai-provider-design
  - a-provider-is-a-driver-under-one-runner
  - an-approved-plan-continues-in-acceptedits
tags:
  - sessions
  - server
---
# A permission mode is the provider's own word

## Context

Orbital knew four permission modes, Claude's, as a type used from the database
to the runner. Another provider asks under other rules: Codex asks when its
sandbox policy requires it.

## Decision

- A mode is stored and sent as the word its provider uses. It means something
  only together with the session's provider.
- Each driver lists its modes: id, name, one line of description, which one is the
  default and which the most careful. `GET /api/providers` sends the list.
- What the runner needs of a mode beyond its name is in the same list: the
  mode that never asks, and the mode that plans with the one its approved plan goes
  on in. The runner compares with those and names no mode itself.
- **A word the provider does not have starts the session in its most careful
  mode**, and the row is corrected to it. No word at all is the user's default for
  Claude, whose word that setting is, and the provider's own default for the rest.
- A session spawned on another provider starts in that one's default mode where its
  parent may change things unasked, and in its planning mode where the parent may not,
  even where both have a mode of the same name. A parent that asks before each change,
  or is refused what was not allowed ahead (Claude's `default` and `dontAsk`), may not:
  the usual mode of the other one would edit without that question. Until the design of the providers it was the
  most careful mode always, which stopped every such child at its first edit.

## Ruled out

- **Mapping onto Claude's four.** A borrowed name would promise a check that does
  not happen.
- **Handing an unknown word to the agent.** What it does with it is not ours to
  know, and a later version may give the word a freer meaning.
- **Refusing to start.** An older Orbital opened on a newer one's database would
  have sessions it can show and not continue.

## Consequences

- Orbital's list and the web app's copy of Claude's modes
  (`web/src/lib/permissionModes.ts`, which adds the colours) have to move
  together until the pickers read the list.
- A provider can have modes Orbital does not offer: the CLI's `default` and
  `dontAsk`, Codex's read-only sandbox. A stored row or a request that names one starts in it, and the row
  keeps it (`DriverModes.notOffered`). The list does not send them, and a running
  session cannot be switched to one.
