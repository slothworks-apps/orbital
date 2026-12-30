---
id: another-agent-reaches-orbitals-tools-with-a-token-per-run
title: "Another agent reaches Orbital's tools over HTTP, with a token per run of a session"
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - a-provider-is-a-driver-under-one-runner
  - a-permission-mode-is-the-providers-own-word
tags:
  - sessions
  - server
  - security
---
# Another agent reaches Orbital's tools with a token per run

## Context

Claude's SDK takes Orbital's tools in-process. Another agent runs as a process of
its own and takes tools from an MCP server. Codex speaks MCP over HTTP.

## Decision

- The tools have one definition that is no provider's
  (`server/src/providers/tools.ts`). The Claude driver wraps it for the SDK, and
  `server/src/providers/toolServer.ts` serves it over streamable HTTP at `/mcp` on
  Orbital's own port, which listens on `127.0.0.1` only.
- **The token says which session it is**; the URL is the same for all. It is random,
  is issued for one run of a session, and opens the tools it was issued with. The API
  token does not open `/mcp`, and a tool token opens nothing else.
- **The Runner ends the token**, when the session is released and when the process
  exits, whatever the driver does. Calls still running are aborted. A driver gets
  `issueToolServer` for its own session only and cannot name another.
- The Host and Origin rules are those of the API. The token is checked before the
  body is read, and the body is limited.
- Nothing here times a call out. **A client whose connection closes has abandoned
  its calls**, and they are aborted. MCP says a lost connection is not a
  cancellation, but that is for servers that can resume a stream; this one cannot,
  so the answer would have nowhere to go.
- The protocol is the MCP SDK's, which was already installed for the Claude SDK. It
  is now a dependency of the server by name, and no package was added.

## Ruled out

- **The session's id in the URL.** It would be a second thing to check against the
  token, and could disagree with it.
- **A port of its own.** One more to find free, and the Host guard to repeat.
- **The API token.** It opens every session, and terminals.
- **A route under `/api`.** The API's guard, the phone's allowlist and forwarding to
  other devices all work on that prefix; outside it none of them has to know an
  exception.

## Consequences

- MCP does not say which call of the agent it is, nor who in the session makes it. A
  driver that can tell passes `identify`; Codex names its thread and the call's id
  with each one, and a subagent has a thread of its own. A tool's `beforeCall` is
  asked with that, so the progress list, the notes, the alerts and the views refuse
  a subagent as they do Claude's. **A call nobody can place counts as a subagent's.**
- An agent that merges the server into the user's configuration needs a name nobody
  else has. Codex gets it as `io_slothworks_orbital`, and Orbital's texts are sent to
  it with that name in place of `orbital`; the rows wear the one name Claude's have,
  since the clients know a view or a note by it.
- Asking the user, by each tool's `asks`, is the driver's to do.
- A process of the same user that reads the agent's memory has the token. It could
  read the API token's file as well.
