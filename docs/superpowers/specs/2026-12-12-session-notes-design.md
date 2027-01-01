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
  back to without scrolling. It serves following several sessions at once:
  coming back to one of them, the procedure or decision it produced is in a
  short list of titles, two clicks away, instead of somewhere up the
  transcript.
- **Where it lives:** Labs, off by default (`session_notes_enabled`). We do
  not know yet how it will be received, and the agent adds notes on its own.
- **What someone already using Orbital notices after updating:** nothing,
  until they turn the Labs switch on. After that, Orbital sessions get the
  note tools, and a session with notes shows a notes chip in its header.
  Someone who already had the switch on finds the notes folded since
  2027-01-01; before, they opened unfolded.
- **What can be set:** only the Labs switch.

## Behaviour

### Who writes notes

- Only the agent creates and changes notes, through tools on Orbital's
  `orbital` MCP server. The user asks for a note in words, or the agent
  decides one is worth keeping.
- The tools are `notes_add` (title, body, asked), `notes_update` (id, title and/or
  body), `notes_remove` (id) and `notes_list`. The agent reads its notes only
  through `notes_list`. Notes are never injected into its context: a note is
  for the user, not an instruction to the agent. A deletion or a restore by
  the user is not reported to the agent either; it sees the result only in
  `notes_list`.
- `asked` is required: whether the user asked for this note or the agent
  saved it on its own. The note shows it ("you asked" / "on its own"), so the
  user sees how often the agent saves unasked.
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
- A session holds at most `NOTES_PER_SESSION_MAX` notes (deleted ones do not
  count). Past that limit
  `notes_add` is refused, and the error tells the agent to update or remove
  a note first.
- Notes are listed newest first. Updating a note does not move it.

### What the user does

- Notes open folded, each showing its title and when it was saved, so a long
  list can be scanned. A click on the title (or the caret beside it) unfolds
  the note, and another folds it. A session's only note opens folded too;
  only one opened from the transcript is unfolded already. What is unfolded is forgotten when the
  panel closes.
- Read the notes, copy one (title and body as markdown), delete
  one. Deleting takes one click, with no confirmation, because the agent may
  add notes nobody asked for.
- **Undo has no limit.** Deleting hides the note; it can be restored from the
  panel while it stays open, and from the note's transcript row at any time
  after. A deleted note is gone for the agent (`notes_list`,
  `notes_update`) until it is restored.
- No editing in the UI. To change a note, the user asks the agent.

### Showing it

- **The way in (77d):** a chip in the session header's state row, beside the
  subagent and task chips: the note glyph and the number of notes. It exists
  only while the session has notes. The number is a stock count, like the
  subagent chip's, not an unread badge: reading changes nothing.
- **The notes (77a, 77c):** the third panel at the right edge, the subagent
  panel's slot; one slot, so opening a moon's panel swaps the notes out.
  Nothing in it accepts text; its footer says the agent keeps the notes.
- **In the transcript (77b):** the note tool calls render as quiet rows
  instead of generic tool rows: "Saved to notes", "Updated note", "Removed
  note" (struck through, no actions), and "Deleted from notes" with Undo once
  the user deleted it. A save row also says "you asked" or "on its own".
  Open › opens the panel at that note, unfolded and outlined; ✕ deletes it.
  `notes_list` and refused calls stay ordinary tool rows.
- No notification, no sound, nothing on the map, the sidebar or the card.
  Saving a note does not change the session's state.

The look comes from Claude Design, "Feature - Session notes", artboards
77a–77f.

### Lifecycle

- Notes belong to one session and live in Orbital's database
  (`session_notes`), not in the transcript. The transcript cannot represent a
  deletion made from the UI, and notes must outlive a rewind.
- This is not a format of Orbital's own that locks anyone in: every note's
  content is also in the CLI transcript, as the input of its `notes_add` or
  `notes_update` call, and Copy gives any note as markdown. The table adds
  only the user's deletions and the copies made on fork and Clear. The design
  proposed one markdown file per session; a table keeps delete, restore and
  copy atomic, and nothing is written into the CLI's `~/.claude`.
- **Rewind:** notes stay. A note is information, not a message, and anything
  the user does not want is one click away. Nothing disappears behind the
  user's back.
- **Fork, handoff and Clear on the same device:** the new session gets a copy
  of the notes that are not deleted, under the same ids: the forked
  conversation remembers them, so its `notes_update` and `notes_remove` calls
  and the transcript rows it carries over keep resolving to the copies. A row
  whose note the copy did not take (deleted before the fork) says "not in
  notes". From then on each session's notes change independently.
- **A session that is deleted** takes its notes with it. Archiving keeps
  them.
- **Turning the Labs switch off:** the sessions lose the tools and the system
  prompt paragraph from their next start, and the notes are hidden on the
  desktop and the phone. Nothing is deleted. Turning it on again shows them
  again.

### How the Mac keeps it

- Table `session_notes`: `id`, `session_id`, `title`, `body`, `asked`,
  `created_at`, `updated_at`, `deleted_at`. A user's deletion sets
  `deleted_at`; a restore clears it. The agent's `notes_remove` deletes the
  row: there is nothing to restore. Ids are short and opaque, and the agent sees them through
  `notes_list` and the results of `notes_add`. An id is unique within its
  session only (a fork's copy keeps it), so the key is
  `(session_id, id)`.
- `ApiSession.noteCount` is the number of notes not deleted, carried whenever
  the switch is on and the session has any note rows at all — 0 once the
  user deleted every note — and null otherwise. A count that is not null
  tells a client the notes exist and the switch is on: a phone that has not
  stored the Mac's switch keeps showing a deleted note's Undo by it. The
  chip and "N notes ›" show only when it is above 0, so the header needs no
  extra read.
- Routes: `GET /api/sessions/:id/notes` (deleted notes included, marked, so
  a transcript row can offer Undo), `DELETE /api/sessions/:id/notes/:noteId`
  and `POST /api/sessions/:id/notes/:noteId/restore`. Changes reach open clients over
  the existing session WS topic, so a note the agent adds or a deletion on
  the phone shows up everywhere.
- The settings key `session_notes_enabled` gates the tools, the routes
  (403 `session_notes_disabled`) and the count on the session.

## Phone

Built for the phone too:

- An icon and the number of notes, the last counter in the session's header
  ([[2026-12-31-phone-session-details-design]]), only while the
  session has notes, opens a sheet (77e) with fold, copy, delete and Undo;
  its notes open folded too, and a tap on the title unfolds one.
  Tapping a save row in the transcript opens the sheet at that note, unfolded. No
  swipe to delete.
- The transcript rows come with the shared `TranscriptView`.
- The routes go on `server/src/remote/allowlist.ts` in the `sessions` grant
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
