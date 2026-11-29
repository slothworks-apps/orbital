---
id: 2026-11-29-fork-and-handoff-design
title: Fork and handoff — carry a session on, here or on another device
type: spec
status: active
domain: sessions
related:
  - why-orbital
  - device-federation
  - an-orbital-session-drives-orbital-through-a-catalog
  - labs-features-move-to-regular-settings
  - helper-queries-run-under-the-sessions-account
  - a-fork-moves-as-the-sdks-own-fork-over-a-memory-store
  - phone-picks-the-device-of-a-fork
tags:
  - sessions
  - labs
  - remote
  - mcp
---
# Fork and handoff

A session's context is either too valuable to throw away or too full to keep
going in. Two actions on a session carry its work on in a new one:

- **Fork** — a new session with the whole conversation so far. The original
  keeps running. For trying a second approach, or for taking a side question
  out of the main line, without losing what the session knows.
- **Handoff** — the original writes a handoff (goal, state, what is done,
  what is left, key files and decisions), a new session starts with that
  handoff and a clean context, and the original ends. For a session whose
  context is full of dead ends, where Clear would lose too much.

Both take an optional **note**: what the new session should do next, or do
differently. Both can start the new session **on another device** of the
group. Both are reachable from a session through the `orbital` MCP server.

## Scope

- **Who it is for:** anyone who runs long sessions — the CLI has `--fork-session`
  and people write handoff prompts by hand today.
- **Where it lives:** Labs, off by default (`fork_enabled`). Nobody who
  updates sees a change until they turn it on.
- **What someone notices after updating:** nothing. With the switch on, the
  session context menu (right-click on a planet, a card or a sidebar row) and
  the phone's session sheet gain *Fork…* and *Hand off…*, and two text fields
  appear under the switch.
- **What can be set:** the switch; the fork's instructions and the handoff's
  instructions, each a text that replaces the built-in default (empty = the
  default).

## How each one works

### Fork

The new session is the SDK's own fork: `resume` with `forkSession: true`, the
new id pinned by Orbital. Same folder, Claude directory, model, permission
mode and tags as the original. Its first message is the fork instructions,
then the note when there is one. The built-in instructions tell it that it is
a fork, that the original still runs, and — without a note — to confirm in
one line and wait.

### Handoff

1. A helper query writes the handoff: the session's transcript resumed with
   `forkSession: true`, `persistSession: false`, no tools, one turn, under the
   session's own account (adr `helper-queries-run-under-the-sessions-account`).
   No transcript is written and the original is not interrupted. The handoff
   instructions are its prompt.
2. A new session starts in the same folder, directory, model, mode and tags.
   Its first message is a fixed framing line, the handoff text, then the note.
3. The original ends, as End does.

When a session hands **itself** off through MCP, the agent writes the handoff
itself (`summary`), no helper query runs, and the original ends once its
current turn ends — not mid-call.

### On another device

Picking a device in the dialog adds a folder field, prefilled with the
session's folder, with the device's folder chooser. Model and mode carry; the
Claude directory is the device's default (ids mean nothing across devices).
Tags do not travel: the member's own tag rules tag the new session.

- **Handoff** is a spawn on that member with the composed first message.
- **Fork** ships the transcript: the source reads its `.jsonl`, sends it with
  the channel's chunked `blob_put` as `application/x-claude-transcript+jsonl`
  (staged under `<dataDir>/fork-in/`, not the image store), then asks
  `POST /api/sessions/fork-in`. The member makes the fork with the SDK's
  `forkSession` over an in-memory session store — fresh uuids, a new id — and
  writes the result as `<its claude dir>/projects/<cwd key>/<new id>.jsonl`,
  then resumes it with the first message. Nothing is copied under the
  original's id, so no second session with that id appears anywhere.
- The member must announce the `fork-in` capability in its hello; one that
  does not is not offered for a fork (handoff only needs `sessions`).
- **Code does not travel.** When the session's folder has uncommitted changes
  the dialog says so before a move to another device, and the first message
  says the session now runs on another machine whose files may differ.

A request that came over a channel (`x-orbital-device`) may target only the
session's own device or the device that asked — never a third one, which
would spend this device's grant there on another member's behalf.

## Surfaces

- **Server:** `POST /api/sessions/:id/fork` `{ mode: 'fork' | 'handoff', note?,
  to?, cwd?, summary? }` → `{ ok, sessionId, machine? }`; it runs on the
  session's own device (the federation already routes a session path there).
  `GET /api/sessions/:id/fork-check` → `{ uncommitted }` for the dialog's
  warning. `POST /api/sessions/fork-in` answers only a member's request.
  `fork_enabled` is checked for requests that did not come over a channel.
- **MCP:** `fork_session` and `handoff_session` in the control catalog,
  params `id`, `note?`, `to?` (target device — `machine` already means the
  device the operation runs on), `cwd?`, `summary?` (handoff). On the calling
  session `handoff_session` sends `caller: true` (`marksCaller`).
- **Web:** a *Fork / Hand off* dialog (mode switch, note, device, folder,
  warning). Settings → Labs: the switch and the two instruction texts. The
  three settings are shared across the group.

## Phone

Built for the phone too: the session sheet gets *Fork…* and *Hand off…* with
the note, on the session's own device (no device or folder choice on the
phone — the folder chooser there is its own work: idea
`phone-picks-the-device-of-a-fork`). The switch is set on the Mac; the phone
reads it with the rest of the Mac's settings. The
route is on the allowlist (`sessions` group); the entries are gated in
`MAC_FEATURES` on the desktop version that serves the route, since the phone
updates first.

## Approaches considered

- **Fork across devices by copying the transcript under its own id and
  resuming with `forkSession` there.** The copy would be indexed on the
  member as a second session with the original's id, which federation refuses
  to hold twice. Ruled out for the in-memory fork above.
- **Rewrite the transcript's ids ourselves.** A format of Orbital's own over
  the CLI's; the SDK's `forkSession` already does it. Ruled out.
- **Handoff by sending the original a "write a handoff" message.** Pollutes
  its transcript, waits on a busy session, and fails on a terminal one. The
  helper query reads the same context without touching it.
- **Carry the code (push the branch, check it out there).** Asked and left
  out: a warning is enough for now.
