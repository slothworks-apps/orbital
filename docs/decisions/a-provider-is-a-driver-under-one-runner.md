---
id: a-provider-is-a-driver-under-one-runner
title: A provider is a driver under one runner
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
  - ai-provider-compatibility
tags:
  - sessions
  - server
---
# A provider is a driver under one runner

## Decision

Sessions of every provider run under one runner, which owns status, the turn
queue, sleep, decisions and publishing. A provider is a driver that translates
its agent's events and declares what it can do. The UI goes by those
capabilities, not by the provider's name.

Codex is the first provider after Claude, then Antigravity, then Grok Build.

## Ruled out

- **A runner per provider.** Safest for Claude, but the rules that decide when a
  session needs the user would exist several times and drift apart.
- **Other agents imitating the Claude SDK.** What does not fit Claude's shapes
  would show as odd behaviour. Fit for a spike.
- **Everything over ACP.** Claude would lose edited approvals, MCP control,
  pinned ids and terminal sessions. ACP serves the providers that speak it, as
  one driver among others.
- **An agent loop of our own.** Tools, sandbox and permissions would be ours to
  build, and most subscriptions would be lost.

## Consequence

The existing runner has to be split first. The tests that drive it, and a
recorded stream replayed through it, must give the same result before and after.
