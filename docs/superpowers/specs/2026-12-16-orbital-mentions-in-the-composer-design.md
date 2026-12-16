---
id: 2026-12-16-orbital-mentions-in-the-composer-design
title: Mention a session, a tag, a device, a profile or a model in the composer, and copy a session's id
type: spec
status: active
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

The reason for all three: when a session is asked to start one or more other
sessions, the user can hand it the exact parameters instead of describing
them and hoping the agent finds the right ones.

## Copy session ID

- A new item, **Copy session ID**, in the session menu next to Copy path. It
  copies the bare id (`sessions.id`) and reports like Copy path does.
- It needs no machine: the id is already on the row, so the item is offered
  for a session whose device is offline too (`NEEDS_NO_MACHINE`).
- The phone's session sheet gets the same item, through the shared
  `menuFor` rule.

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
  Models. With nothing typed, each section shows its few nearest rows.
- Typing filters across all sections by name. Typing a kind and a colon
  (`#tag:`, `#session:` …) narrows the list to that kind and shows all of
  it.
- **Sessions**: the whole group, ordered by last activity. Running and
  recently ended sessions are offered at once; archived ones only once
  something is typed. The session the composer belongs to is not offered.
  A row shows the title the map shows and, for a session on another device,
  that device's name.
- **Tags**: all tags, in their own order.
- **Devices**: this device and the group's members that can run sessions
  (the `sessions` capability, so no phones). On a device outside a group
  the section holds this device alone.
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
- The title in a session mention is a snapshot. The id is what counts; a
  later rename does not rewrite old messages.
- A trailing space follows the accepted mention, as with `@path`.

### Colouring and pressing

- In the composer a mention is tinted once it resolves: a session or device
  whose id is known, a tag, profile or model whose name is known. One that
  does not resolve stays plain text. Hand-typed mentions are valid; the list
  is a convenience, not the only way in.
- In the transcript a session mention in a user turn is pressable and opens
  that session, the way a path opens a file. The other kinds are tinted
  only.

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
- **What an existing user notices:** a new item in the session menu. Nothing
  else changes until they type `#` at the start of a word. A message that
  begins a line with `# ` as a markdown heading gets a list that closes on
  the next keystroke.
- **What can be set:** nothing.

## Phone

Built for the phone too, in the same change.

- The composer is the same component on the phone, so the trigger, the list
  and the text come with it. The session sheet gets Copy session ID.
- Sessions, tags and devices come from what the phone already holds (its
  session list, `GET /api/tags`, its roster). Models come from
  `GET /api/models` and profiles from `GET /api/claude-dirs`, both on the
  allowlist under their own capabilities; a phone without the capability
  gets no such section rather than an error.
- No new route, and so no `MAC_FEATURES` gate: a mention is text, and an
  older Mac delivers it unchanged. What an older Mac lacks is the new
  `spawn_session` parameters, so its agent can honour the device and the
  model but not the tags or the profile.
- Profiles on the phone are those of the Mac the session runs on.

## Design brief for Claude Design

The mention list needs a design before the UI is built. The brief:

> Design the composer's mention list in Orbital: the popup that opens when
> `#` is typed, beside the existing `/` command and `@` file popups, and in
> the same family as them. Constraints:
>
> - One list with five sections in a fixed order: Sessions, Tags, Devices,
>   Profiles, Models. Any section may be empty and is then absent.
> - With nothing typed, a section shows only a few rows; with a kind typed
>   (`#tag:`) the list is that one section in full. Show both states, and a
>   filtered state with matches in several sections.
> - A session row needs its title, its state as the map shows it, and the
>   name of its device when it is not this one. A tag row carries the tag's
>   hue. A device row tells online from offline. A model row may carry its
>   blurb.
> - The mention in the composer and in a sent message is plain text that is
>   tinted, not a chip: `#session:Fix the login (3f2a9c1e-…)`. Show how the
>   id part reads next to the name, in the composer and in the transcript,
>   and the hover or pressed state of a session mention in the transcript.
> - The phone: the same list above the keyboard, in the phone composer.
> - Planets and Desk themes both.
> - Calm rules of `docs/why-orbital.md`: no motion beyond what the existing
>   popups have.
>
> Also the Copy session ID item in the session menu and in the phone's
> session sheet: its glyph and its place among the copy items.

Until the canvas exists, only what does not depend on it is built: the copy
item's behaviour, the tokenizer, and `spawn_session`.

## Tests

Worth a test: the tokenizer and the completion context for `#` (position
rule, quoted names, the parenthesised id, text that is not a mention), and
the spawner's resolution of tags and a profile, locally and for a member
that ignores them. Not the popup's rendering.
