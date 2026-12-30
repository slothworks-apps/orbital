---
id: switching-a-provider-off-hides-its-sessions
title: Switching a provider off hides its sessions and does not end them
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - a-conversation-without-a-file-is-asked-of-its-provider
  - why-orbital
tags:
  - sessions
  - server
  - providers
---
# Switching a provider off hides its sessions and does not end them

At first, switching Codex off in Settings › Experimental stopped its running
sessions and left them on the map to be read. The switch then cost work: a turn cut
short, though all the user wanted was the screen as it was before.

## Decision

- Off, a provider's sessions are nowhere: not in a list, the map, the history,
  search, stats, projects, the errors and their count, nor in anything published. Their processes run on.
- One place decides it, `HiddenSessions`. The lists leave the providers out in their
  query; the hub gives no socket a frame about such a session, which covers
  notifications and the phone's wake as well; a request about one is answered 404,
  or 422 with the name of the switch when it would change something.
- The server's own books go on, since they listen before the hub's sockets do. On
  again, the sessions come back as they stand by then.
- The switch belongs to the group, so sessions that other devices run on that
  provider are hidden too, and so are those devices' plans of it in Limits.
- Settings say in one quiet line under the switch how many of its sessions are still at
  work or wait for an answer on this device, and in a group that the switch is the whole
  group's. At first they said nothing. But Orbital shows honestly how many sessions run
  (`why-orbital`), and work that goes on and takes from a plan has to be told of
  somewhere. The count is in `GET /api/providers`, and only for this device's own window.

## Consequence

- A hidden session that waits for an answer waits until the switch is on again. When
  it comes back and still waits, that is told once, as any other.
- An alert armed on a hidden session waits: a moment that came meanwhile rings once the
  switch is on again, since a ring nobody could hear would have used it up.
- A hidden session stopped by a usage limit is not continued at the reset, and what was
  queued for it is kept. Both happen once the switch is on again. One that runs into the
  limit while hidden waits too; its provider is not asked for the reset, the last reading
  has it, and without one the session is continued when it is shown.
- An update of the server still counts hidden sessions among those it would cut off.
