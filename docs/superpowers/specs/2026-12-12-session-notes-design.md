---
id: 2026-12-12-session-notes-design
title: Session notes — information the agent keeps at hand for the user, per session
type: spec
status: active
domain: sessions
related:
  - why-orbital
  - 2026-11-09-progress-list-design
  - 2026-11-29-fork-and-handoff-design
  - 2026-09-20-pinned-sessions-design
tags:
  - session-notes
  - labs
  - mcp
---
# Session notes

While working in a session, the agent often produces something the user will
need again: a procedure, a command to run later, where something lives, a
decision. A few turns later it has scrolled away in the transcript, and
finding it means reading back through everything.

A **session note** is a piece of information kept with one session: a short
title and a markdown body. The agent writes notes, either because the user
asked ("save this to notes") or on its own, sparingly. The user reads, copies
and deletes them.

The word "pin" already means pinning a session to the map
(`2026-09-20-pinned-sessions-design`), so this feature is called notes, not
pins. The fork and handoff dialogs also have an optional "note" field. That is
a different thing: one-off instructions for the new session.

## Scope

- **Who it is for:** anyone who works through long sessions and gets
  instructions, procedures or decisions from the agent that they want to come
  back to without scrolling.
- **Where it lives:** Labs, off by default (`session_notes_enabled`). We do
  not know yet how it will be received, and the agent adds notes on its own.
- **What someone already using Orbital notices after updating:** nothing,
  until they turn the Labs switch on. After that, Orbital sessions get the
  note tools, and a session's notes show in the session panel once it has
  any.
- **What can be set:** only the Labs switch.

## Behaviour

### Who writes notes

- Only the agent creates and changes notes, through tools on Orbital's
  `orbital` MCP server. The user asks for a note in words, or the agent
  decides one is worth keeping.
- The tools are `notes_add` (title, body), `notes_update` (id, title and/or
  body), `notes_remove` (id) and `notes_list`. The agent reads its notes only
  through `notes_list`. Notes are never injected into its context: a note is
  for the user, not an instruction to the agent.
- Turning the feature on adds a short paragraph to the session's system
  prompt:
  - Save a note when the user asks for one.
  - On its own, save a note only for something durable the user will come
    back to: a procedure, a command, where something lives, a decision.
  - Prefer updating an existing note to adding a near-duplicate.
  - Never put secrets in a note: passwords, tokens or keys.
- Only Orbital sessions get the tools. A terminal session cannot be given an
  MCP tool, so it has no notes, by design.
- Only the main session writes notes. Subagents share the MCP server, and a
  `PreToolUse` hook refuses their calls, as it does for the progress list.

### What a note is

- A title (one line, at most `NOTE_TITLE_MAX` characters) and a markdown body
  (at most `NOTE_BODY_MAX` characters), rendered the way transcript messages
  are, code blocks with their copy button included.
- Text only. A note keeps no link to the message it came from: it is the
  information that matters, not where it was said.
- A session holds at most `NOTES_PER_SESSION_MAX` notes. Past that limit
  `notes_add` is refused, and the error tells the agent to update or remove
  a note first.
- Notes are listed in the order they were created. Updating a note does not
  move it.

### What the user does

- Read the notes, copy one (title and body as markdown), delete one. Deleting
  takes one click, with no confirmation, because the agent may add notes
  nobody asked for.
- No editing in the UI. To change a note, the user asks the agent.

### Showing it

- **The notes:** the session's notes are shown with the session panel,
  wherever Claude Design places them. A session with no notes shows nothing
  extra.
- **In the transcript:** a `notes_add` or `notes_update` call renders as a
  quiet row: "Note saved: <title>" or "Note updated: <title>". The row has a
  way to open the notes and to delete that note while it still exists. A
  `notes_remove` call renders as "Note removed: <title>". `notes_list` renders
  as a plain, collapsed tool call.
- No notification, no sound, no badge or counter on the map, the sidebar or
  the card. Saving a note does not change the session's state.

The look and the exact placement come from Claude Design ("Feature – Session
notes").

### Lifecycle

- Notes belong to one session and live in Orbital's database
  (`session_notes`), not in the transcript. The transcript cannot represent a
  deletion made from the UI, and notes must outlive a rewind.
- **Rewind:** notes stay. A note is information, not a message, and anything
  the user does not want is one click away. Nothing disappears behind the
  user's back.
- **Fork, handoff and Clear on the same device:** the new session gets a copy
  of the notes. From then on each session's notes change independently.
- **A session that is deleted** takes its notes with it. Archiving keeps
  them.
- **Turning the Labs switch off:** the sessions lose the tools and the system
  prompt paragraph from their next start, and the notes are hidden on the
  desktop and the phone. Nothing is deleted. Turning it on again shows them
  again.

### How the Mac keeps it

- Table `session_notes`: `id`, `session_id`, `title`, `body`, `created_at`,
  `updated_at`. Ids are short and opaque, and the agent sees them through
  `notes_list` and the results of `notes_add`.
- `ApiSession` carries a note count only when there are notes and the switch
  is on, so the panel knows whether to show the notes without an extra read.
- Routes: `GET /api/sessions/:id/notes` and
  `DELETE /api/sessions/:id/notes/:noteId`. Changes reach open clients over
  the existing session WS topic, so a note the agent adds or a deletion on
  the phone shows up everywhere.
- The settings key `session_notes_enabled` gates the tools, the routes
  (403 `session_notes_disabled`) and the count on the session.

## Phone

Built for the phone too:

- A way to open the session's notes from the session screen, and a sheet that
  lists them with copy and delete.
- The transcript rows come with the shared `TranscriptView`.
- Both routes go on `server/src/remote/allowlist.ts` in the `sessions` grant
  group. The phone gates the feature in `MAC_FEATURES`, because the phone
  updates before the Mac.

## Not in this feature

- Notes shared across a folder or project. Worth doing later; see the idea
  `notes-shared-across-a-folder`.
- Creating or editing notes by hand in the UI.
- Pinning a message or a selection of text from the transcript directly.
- Carrying notes along with a fork or handoff to another device.
- Notes for terminal sessions.
- Reordering notes.
