---
id: an-update-hands-the-server-over-when-it-did-not-change
title: An update hands the server over when it did not change, and continues what a restart cut off
status: in-force
type: adr
domain: desktop
related:
  - 2026-10-20-update-restart-keeps-sessions-design
  - the-desktop-app-updates-itself
  - a-session-ends-only-when-the-user-ends-it
tags:
  - updates
  - sessions
---
# An update hands the server over when it did not change, and continues what a restart cut off

## Context

Every update restart stopped the server, and with it every session Orbital
runs: a turn in flight was cut off, a permission card lost. The Agent SDK
talks to each `claude` process over its pipes, which nothing can reattach to
once the server holding them exits.

## Decision

- The server runs as a detached process (`ELECTRON_RUN_AS_NODE` through the
  app's own binary) instead of an Electron utility process, which dies with
  the app. A build id over everything the server process loads tells whether
  an update changes it; when it does not, the quitting app hands the server
  over and the updated app adopts it.
- When the server does change, the restart from the prompt writes down the
  sessions it cuts off, and the next server sends each one a message to
  continue. The message is a real turn in the transcript.

## Alternatives

- **A process broker that outlives the server and keeps the CLI pipes.**
  The only way a turn survives a server that changed. Ruled out for now: the
  SDK cannot attach to a CLI already past its handshake, so the server would
  speak the CLI's stream protocol itself on reconnect, and replay the
  permission and hook requests that were in flight — an undocumented layer
  that moves with every SDK release.
- **Draining: the old server finishes its turns while the new one serves
  the rest.** No protocol work, but two versions on one SQLite database,
  two watchers on `~/.claude`, and migrations that must stay compatible
  backwards.
- **Continuing automatically, without asking.** It sends a message on the
  user's behalf; here it happens only from the prompt's "Restart and
  continue" or a restart the user asked to wait for.

## Consequences

- Most updates, which change only the app or the web, restart no session.
- The server is a second process named Orbital in Activity Monitor, with no
  Dock icon.
- A turn cut off by a restart that changed the server still loses what was
  in flight — a running shell command dies half done — before it continues.
- The app's shutdown path must never leave the server running except for a
  handover: the server stops itself when its owner is gone, or when nobody
  adopts it within two minutes.
