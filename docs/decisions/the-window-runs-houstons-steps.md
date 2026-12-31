---
id: the-window-runs-houstons-steps
title: The model only proposes; the window runs Houston's steps
type: adr
status: in-force
domain: control
related:
  - 2026-12-30-command-orbital-in-words-design
  - an-orbital-session-drives-orbital-through-a-catalog
  - orbitals-own-questions-go-to-the-sessions-provider
tags:
  - server
  - web
  - mobile
---
# The model only proposes; the window runs Houston's steps

## Context

Houston turns a sentence into actions. Orbital already has a catalog of operations a
model can call through MCP tools, so the short way was to give a session those tools and
the sentence. The other way is one call without tools that answers with a plan.

## Decision

- `POST /api/command` makes one call with no tools and returns a proposal: steps, a
  question, or nothing. It changes nothing.
- The server checks the answer against the lists it sent. A name, a value or an operation
  that is not there becomes a question, never a step.
- What waits for a click is decided by code (`waitsForClick` in `shared/src/houston.ts`),
  from a class each operation has. The model has no say in it.
- The window that asked runs the steps, through the routes its buttons use.

## Why

- **A title is written by a conversation.** A session title that reads like an order can at
  most lead to a wrong proposal, never to a call outside the classes.
- **No second set of rights.** A phone without a grant is refused by the same route that
  refuses its button.
- **The confirmation is the thing that runs.** The user edits the steps, and exactly those
  run. With tools, the model would decide again after the click.
- **One call is fast.** The trial's median was 2.3 s; a loop with tools takes several turns.

## Consequences

- An operation is offered only once it has a class, a runner in `web/src/houston/run.ts`
  and words. The MCP catalog growing does not grow Houston.
- A list stops if the window goes away while it runs. What was done stays done.
