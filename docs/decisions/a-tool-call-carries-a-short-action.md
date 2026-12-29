---
id: a-tool-call-carries-a-short-action
title: A tool call carries a short action
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
  - a-provider-is-a-driver-under-one-runner
tags:
  - sessions
  - server
  - web
---
# A tool call carries a short action

## Decision

Every tool call the server reports carries an `action`: what the call does, in
Orbital's words, beside the raw tool name and input. Whatever has to know what a
call does reads the action.

The action holds the kind and the short things that identify the call: a path, a
search pattern, a URL, an MCP server and its tool. The texts that can be long, a
shell command and what an edit writes, stay in the raw input. `shellCommandOf`
and `fileEditOf` read them from there.

`shared/src/toolActions.ts` is the one place that turns Claude's names into
actions. It also holds the one fallback: `actionOf` derives the action of a call
that came without one, from an older Mac or an older member of a group.

What is Claude's own mechanics still goes by its names: background tasks, the
harness's approval of its own commands, the shell intent hook, the context
report, and the tool names stored with the stats.

## Ruled out

- **The whole edit and command inside the action.** Readers would never touch
  the input, but each text would go out twice, through the relay as well,
  and in a long session they are a good part of what is sent.
- **Removing from the input what the action holds.** Nothing would be sent
  twice, but an older phone reads the input, and so does the raw view of a call.
- **Deriving the action in each client only.** Nothing extra would be sent, but
  every client would have to know the names of every provider, and a phone that
  is older than a provider could not show its calls.

## Consequence

A provider whose edits do not look like Claude's has to give `fileEditOf`
something it can read: its driver writes the input in a known shape, or
`fileEditOf` learns another one.

Codex took the second way: it sends each edit as a ready diff, for every file it
makes, changes, deletes or moves. `fileEditOf` reads that beside before-and-after
texts. Rebuilding the texts from the diff would have lost the line numbers.
