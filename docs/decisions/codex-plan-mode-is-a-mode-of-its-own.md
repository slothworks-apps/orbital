---
id: codex-plan-mode-is-a-mode-of-its-own
title: "Codex's plan mode is a permission mode of its own, in the read-only sandbox"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-control-design
  - a-permission-mode-is-the-providers-own-word
  - an-approved-plan-continues-in-acceptedits
tags:
  - sessions
  - server
  - codex
---
# Codex's plan mode is a permission mode of its own

## Context

Codex has two settings where Claude Code has one: a sandbox (read only, workspace,
full access) and a way of working (default, plan). Its plan mode is instructions to
the model and nothing else: tried with 0.180.0, a turn in plan mode writes files when
the sandbox lets it. Orbital has one list of modes, and its plan card says that
nothing changes until the plan is approved.

## Decision

**Plan** is one more mode in Codex's list, after the three of its own menu. It is Codex's
plan mode in the read-only sandbox, always. An approved plan goes on in Ask for approval,
or in the read-only sandbox where the settings allow no more; the user can pick another mode before
approving.

It is in the list only when the installed Codex offers plan mode.

## Considered

- **A second switch beside the mode.** It shows what Codex has, but only for Codex,
  in every place a mode is chosen, for one extra pair: planning with full access.
- **Plan over whatever sandbox the session is in.** It is what Codex's own client
  does. The card would then promise what only the model's good will keeps.
- **Going back to the mode before Plan.** The approval would mean something else each
  time, and after a start in Plan there is no mode before.

## Consequences

- A plan that needs a command outside the read-only sandbox asks for it.
- Codex keeps the two settings apart, so the driver sends both when either changes.
