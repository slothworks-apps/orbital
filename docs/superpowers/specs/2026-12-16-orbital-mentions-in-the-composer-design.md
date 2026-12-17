---
id: 2026-12-16-orbital-mentions-in-the-composer-design
title: Mention a session, a tag, a device, a profile or a model in the composer, and copy a session's id
type: spec
status: done
domain: web
related:
  - 2026-09-20-composer-design
  - 2026-09-29-composer-rich-editor-design
  - 2026-09-30-a-session-spawns-sessions-design
  - 2026-10-24-session-context-menu-design
  - 2026-10-19-member-grants-design
  - 2026-10-04-multiple-claude-directories-design
  - 2026-10-16-device-group-design
tags:
  - composer
  - sessions
  - ui
---

# Mention a session, a tag, a device, a profile or a model in the composer, and copy a session's id

Three changes that belong together.

1. **Copy session ID.** The session menu gets an item that copies the
   session's id.
2. **`#` mentions.** Typing `#` in the composer opens a list of what Orbital
   knows: sessions, tags, devices, profiles and models. Accepting a row
   writes a mention into the message as plain text.
3. **`spawn_session` takes tags and a profile.** So a message such as "start
   a session for this on `#device:Mac Studio (…)` with `#tag:Work` and
   `#model:opus`" has somewhere to land.

The design is `Feature - Mention list.dc.html`: 79a in situ, 79b the list's
states, 79c the five row kinds, 79d the tint and the session mention's hover
and press, 79e the phone, 79f Copy session ID. Where this spec and the canvas
disagree on what is drawn, the canvas wins; where they disagree on behaviour,
ask.

The reason for all three: when a session is asked to start one or more other
sessions, the user can hand it the exact parameters instead of describing
them and hoping the agent finds the right ones.

## Copy session ID

- A new item, **Copy session ID**, in the session menu. It leads the copy
  items, above Copy path, with a glyph of its own (79f). It copies the bare
  id (`sessions.id`); the menu closes, as after Copy path.
- It needs no machine: the id is already on the row, so the item is offered
  for a session whose device is offline too (`NEEDS_NO_MACHINE`).
- The phone's session sheet gets the item in a group of its own between Pin
  and Clear, with the id's first characters on the right. A tap closes the
  sheet and the ✓ confirmation row says what was copied. The whole id goes
  to the clipboard.

## Mentions

### The trigger

- `#` opens the mention list. `@` stays files only, `/` stays commands.
- The same position rule as `@`: at the start of the text or after
  whitespace. A `#` inside a word (`issue#12`, a URL fragment) opens nothing.
- A `#` followed by text that matches nothing (`#123`, a markdown heading)
  is ordinary text: the list closes when nothing matches, and nothing is
  coloured.

### The list

- One list in sections, in this order: Sessions, Tags, Devices, Profiles,
  Models. With nothing typed, each section shows its two likeliest rows:
  sessions by last activity, tags by how many sessions carry them, this
  device first, the default profile first, the session's own model first.
  An empty section is absent, heading and all.
- A section's heading says how many there are and names the kind
  (`2 of 14 · #session:`); pressing the kind narrows the list to it.
- Typing filters across all sections by word prefix, as the other popups
  filter by prefix: `cli` finds "Client A invoice export" and "Clean up the
  client fixtures". Typing a kind and a colon (`#tag:`, `#session:` …)
  narrows the list to that kind, in full and without a section heading; what
  follows the colon filters inside it. A long kind scrolls inside the list.
- When nothing matches, the list closes and the text stays plain.
- `#` is also a character of ordinary prose (`#refactor`, `#123`). So on a
  bare filter — no kind typed, something after the `#` — ⏎ sends the message
  as if no list were open, until the selection has been moved by an arrow
  key or the pointer; Tab accepts either way. On `#` alone, on a typed kind,
  or once the selection was moved, ⏎ accepts as in the other popups.
- Opening the list moves nothing: it lies over the transcript, which keeps
  its height and its scroll.
- **Sessions**: the whole group, ordered by last activity. Every
  session the app holds is offered: the running ones and the page of ended
  ones the history has loaded. An older ended session that was never loaded
  is not offered, even when its title is typed; its mention can still be
  written by hand or from Copy session ID. The session the composer belongs to is not offered.
  A row shows the title the map shows and, for a session on another device,
  that device's name.
- **Tags**: all tags, those carried by the most sessions first.
- **Devices**: this device and the group's members that can run sessions
  (the `sessions` capability, so no phones). A member that is offline is
  still offered: the mention is as true as before. On a device outside a
  group the section holds this device alone.
- **Profiles**: the profiles of this device. With one profile the section
  is still shown.
- **Models**: the model catalog of the session's profile; in the new-session
  composer, of the profile chosen there.

### What is written

The mention is plain text in the document, like `/command` and `@path`. It
is coloured by a decoration, not turned into a chip, and the message that is
sent is exactly what the composer shows.

| kind | text |
|---|---|
| session | `#session:Fix the login (3f2a9c1e-…)` |
| device | `#device:Mac Studio (<device id>)` |
| tag | `#tag:Work` |
| profile | `#profile:Personal` |
| model | `#model:opus` |

- An id is written only where the name is not enough. Tag names are unique
  and shared by the group, a profile is matched by name (below), and a
  model's `value` is its own identifier.
- A session on another device also names that device, because reading it
  needs to know where it lives: `#session:Fix the login (<id> on <device id>)`.
  Drop this if `orbital_read` turns out to find a group session from its id
  alone (builder's call to confirm against the code).
- A tag or profile name that contains whitespace is written in double
  quotes: `#tag:"Client A"`. Without them neither the tokenizer nor the
  agent can tell where the name ends. A session's title and a device's name
  need none: they end at the parenthesised id.
- The device the message is written on has no id to give when it is in no
  group, so it is always written `#device:MacBook Pro (this device)`: it
  means "here", and no `machine` is passed for it.
- "This device" is the device the session runs on, which is where the agent
  that reads the message is. In a composer for a session on another member,
  that member is `(this device)` and a session here carries this device's id.
- A title that runs long (a session named by its first prompt) is cut in the
  mention; the id beside it is what identifies the session.
- The title in a session mention is a snapshot. The id is what counts; a
  later rename does not rewrite old messages.
- A trailing space follows the accepted mention, as with `@path`.

### Colouring and pressing

- A mention that resolves is tinted: a session or device whose id is known,
  a tag, profile or model whose name is known. One tint for all five kinds,
  with the id in brackets at half its strength, and nothing else: no fill, no
  ring, no padding, so nothing shifts when a mention resolves (79d). One that
  does not resolve, or whose target is gone, stays plain text, in the
  composer and in the transcript. Hand-typed mentions are valid; the list is
  a convenience, not the only way in.
- The tint never changes the text. In the composer the id is whole, because
  that is the text being edited.
- In the transcript a sent message shows an id cut to its first characters
  and an ellipsis, with the whole id in the tooltip. Selecting and copying
  the message gives the whole id. `(this device)` is never cut.
- In the transcript a session mention in a user turn is pressable and opens
  that session, in history if it has ended. Hovering it underlines it and
  shows the session's state and device. The other kinds are tinted and
  inert.

### How the agent knows what a mention means

- The `orbital` MCP server's instructions gain a short paragraph: the five
  forms, and that the id or name in them is what `spawn_session`,
  `orbital_read` and `orbital_act` take.
- A terminal session has no `orbital` server. The mention still reads as
  text there, and that is all it does. Deliberate: Orbital's own sessions
  come first.

## `spawn_session`

Two new optional parameters.

- `tags`: tag names. Given, they are all of the new session's hand-picked
  tags and replace the one inherited from the parent. Not given, the parent's
  tag is inherited as today. An unknown name is a rejection the model can
  relay, naming the tag; no tag is created by a spawn.
- `profile`: a profile name. Not given, the child runs under the parent's
  profile as today.
  - On this device an unknown name is a rejection.
  - On another device (`machine`), the profile is looked up there by name.
    If that device has none of that name, the session starts under that
    device's default profile and the tool's answer says so, in words the
    model can pass on.

On `POST /api/sessions` a `resume` keeps the profile its session was started
with; a profile named beside it is not used, and the answer says so the same
way as for a profile the device does not have.

`model` and `machine` exist already and take the mention's `value` and
device id as they are.

The request to another member carries the tag names and the profile name. A
member on an older Orbital ignores fields it does not know, so its answer
lacks the confirmation of what was applied; the tool's answer then says the
tags and profile were not applied because that device runs an older version.
Tag rules still tag the child on their own, as today.

## Scope

- **Who it is for:** anyone who asks one session to start others, or who
  points one session at another. That is the multitasking Orbital exists for.
- **Where it lives:** on by default, no switch.
- **What an existing user notices:** a new item in the session menu, and
  `# mention` in the composer's hint line. Nothing else changes until they
  type `#` at the start of a word. A message that
  begins a line with `# ` as a markdown heading gets a list that closes on
  the next keystroke.
- **What can be set:** nothing.

## Phone

Built for the phone too, in the same change.

- The composer is the same component on the phone, so the trigger and the
  text come with it. The list lies over the transcript just above the
  composer, in taller rows, and scrolls inside the space between the header
  and the composer; a tap inserts the mention and closes it (79e). The
  session sheet gets Copy session ID.
- A tap on a session mention in a sent message opens that session; a long
  press copies the whole mention.
- Sessions, tags and devices come from what the phone already holds (its
  session list, `GET /api/tags`, its devices). Models come from
  `GET /api/models` and profiles from `GET /api/sessions/defaults`, both on
  the allowlist; a section the phone cannot get is absent rather than an
  error.
- No new route. A mention is text, and an older Mac would deliver it
  unchanged, but it would neither explain it to the agent nor pass tags and
  a profile on to a new session, and nothing would say so. So the phone's
  list and tint are gated in `MAC_FEATURES`: a session on a Mac older than
  the release that carries this gets neither.
- Profiles on the phone are those of the Mac the session runs on.

## Open in the design

The canvas leaves two questions open, and neither is built:

- `@` file mentions keep their own look, so `#` and `@` differ in one
  prompt. Whether `@` moves to the same tint is undecided.
- A "Copy as mention" row beside Copy session ID, which would copy
  `#session:Title (id)`.

## Tests

Worth a test: the tokenizer and the completion context for `#` (position
rule, quoted names, the parenthesised id, text that is not a mention), and
the spawner's resolution of tags and a profile, locally and for a member
that ignores them. Not the popup's rendering.
