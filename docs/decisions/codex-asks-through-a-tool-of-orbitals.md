---
id: codex-asks-through-a-tool-of-orbitals
title: "Outside plan mode, Codex asks the user through a tool of Orbital's"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-control-design
  - another-agent-reaches-orbitals-tools-with-a-token-per-run
  - a-subagents-question-is-refused-not-relayed
tags:
  - sessions
  - server
  - codex
---
# Outside plan mode, Codex asks the user through a tool of Orbital's

## Context

Codex's `request_user_input` works in plan mode alone. In every other mode the model
can only end its turn with a question in plain text, and the user gets no card.

An MCP call Codex makes is given up after five minutes unless the server's
`tool_timeout_sec` says otherwise. Current models call tools from inside `exec`, a
script that returns after about half a minute: the model is then asked again and
again whether the call is done, each time a request the user pays for.

## Decision

Orbital's MCP server has a tool `ask_user` in Codex sessions: up to four questions
with options, one or several answers each, on the card every session's questions are
on. The answers are the call's result.

- The server's time limit is set to a week in the configuration Orbital passes.
- The server's tools are given to the model directly, not through `exec`
  (`features.code_mode.direct_only_tool_namespaces`), so that a call can wait without
  a request.
- A subagent's question is refused, as a Claude subagent's is.
- In plan mode Codex's own tool stays, on the same card.

## Considered

- **Switching `request_user_input` on everywhere.** Codex refuses it outside plan mode.
- **Through `exec` with the long limit.** The answer arrives, but the model asks for
  it once or twice a minute all the while.
- **Answering at once and sending the answer as the next message.** The model would go
  on, or end its turn, on a question that is still open.

## Consequences

- Whether the model asks through it is up to the model; the tool's description
  and the tips Orbital gives its sessions, which name it, are all there is to steer it.
- The setting is one list, so the user's own `direct_only_tool_namespaces` does not
  hold in Orbital's sessions.
- The question ends with the process: an answer after a restart is a message.
