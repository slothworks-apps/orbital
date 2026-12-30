---
id: a-request-of-a-session-says-so-on-another-device-too
title: A request a session made says so on another device too
type: adr
status: in-force
domain: remote
related:
  - an-orbital-session-drives-orbital-through-a-catalog
  - 2026-12-29-codex-history-and-account-design
tags:
  - remote
  - security
  - server
---
# A request a session made says so on another device too

Some things are the user's alone: an agent may not log a Codex profile in or out. The
server knows an agent's request by the control header. A request that named another
device of the group as `machine` lost it on the way, and was the user's there.

## Decision

- The `http` frame between devices carries `bySession` when a session asked. The device
  that answers gives such a request its own control header, so every route there has
  one question to ask, wherever the session runs.
- The mark can only take rights away. A device that sets it falsely refuses itself.
- What the sender can tell from the request alone stays refused in the catalog
  (`ringSteps`), since a device from before the mark ignores it.

## Ruled out

- **Refusing before it is sent.** The sender does not know whose a profile of another
  device is, and Claude's may be changed.

## Consequence

- A device from before the mark has no profile but Claude's, so nothing refused here is
  open there.
- A setting that a session changes on another device stays on that device, as one it
  changes here does.
