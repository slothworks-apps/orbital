---
id: a-message-from-another-session-is-known-by-orbitals-own-record
title: A message from another session is known by Orbital's own record, not by its text
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
tags:
  - sessions
  - server
  - security
---
# A message from another session is known by Orbital's own record, not by its text

Sessions write to each other: one starts another with a prompt, sends it a
message, gets a reply. In the agent's transcript such a message is an ordinary
user message, Claude's and Codex's alike, so the reader took it for their own.

## Decision

- The server records who sent a message when it delivers it: the table
  `message_senders`, by the session and the uuid the message is written under. The
  uuid is chosen before the message is sent, so the record is there for the first
  row that arrives, and it holds in the history, after a restart and on every
  provider.
- **The sender is whoever the request came from, never what it says.** A tool call
  carries the id of the session it runs in, set by the server and trusted only with
  the server's own key. From another device of the group, the device is the one the
  channel belongs to; it may name only a session that is not known to run
  anywhere else. A phone names none.
- **The agent is told nothing.** What it gets does not change, so no session behaves
  differently because of this.
- The title is read afresh while the session is known, and the one from the time of
  sending is used after that. The tag goes as a name and a hue, since a tag's id
  means something on its own device only.
- The call that sends is a `sessionMessage` action, decided by the server from the
  tool's input. A client does not look at a tool's name.

## Ruled out

- **A line in the message** ("from landing-page: …"). Any text could forge it, and
  the agent would act on it.
- **Matching the text of one session's call to a message in the other.** Two equal
  messages could not be told apart, and the other session can be on another device.

## Consequence

- Messages from before this, and those from a device with an older Orbital, have no
  mark.
- A fork on the same device keeps the marks. One moved to another device loses them.
- What waits for a usage limit is sent as one turn per sender, no longer as one for all.
