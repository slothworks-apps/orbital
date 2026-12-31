---
id: 2026-12-31-phone-session-details-design
title: A quiet session header on the phone, and Session details behind its title
type: spec
status: done
domain: remote
related:
  - 2026-10-09-switch-model-and-mode-from-the-phone-design
  - 2026-12-12-session-notes-design
  - 2026-12-21-armed-alert-design
  - why-orbital
tags:
  - mobile
---
# A quiet session header on the phone, and Session details behind its title

The header of an open session had grown to thirteen things in two rows, nine
of them tappable. The branch was cut to a letter and the model to an empty
box. The header now says which session this is and what it is doing;
everything about how it is set up is one tap away.

Canvas: `Feature - Phone session header`, 89a–89f.

## The header

- **Row 1**: back, the title, the context ring. The whole title is the button
  that opens Session details. The ring has no numbers and opens the context
  report, as the read-out did. A terminal session has no ring, and neither has
  a model whose window is not known: there is nothing to fill.
- **Row 2**: the state, then the counters: progress or the harness step,
  subagents with background tasks, notes. Each is an icon and a number, opens
  its own sheet, and is missing when there is nothing to count.
- Only the title is ever cut. When the state and the counters do not fit side
  by side, the counters take a line of their own.
- One permission mode leaves a mark beside the title: the one that skips every
  check. The user answers differently when nothing will ask before running. A
  mode the phone was not given a description of shows its own word, because no
  mark would read as "it asks".
- With the Mac asleep the state takes the still ink and a hollow dot.

## Session details

One sheet, as tall as its content up to a limit, then it scrolls. Under the
title and the folder:

1. Branch, worktrees its subagents use, changes, pull request.
2. Context, model, permissions, alert, and which device it runs on.
3. Actions that can be taken back, as tiles; the rest as outlined buttons.

Model, permissions and alert turn a page inside the sheet, with a way back; a
second sheet never opens over it for them. Picking a model or a mode returns
to the details. Effort and alert keep their page open, because several picks in
a row are usual there. A model switch still asks ([[a-model-switch-always-asks]]).

A page gives way to the details as soon as its choice can no longer be made: the
Mac falls asleep, or a terminal takes the session. The details say why. A swipe
closes the details and the pages, never a form or a confirm, so a written note
is not lost to a drag.

When an effort or a model switch fails, the phone goes back to what the Mac
last accepted. The effort is said to apply from the next turn, and so is a mode
that sets a sandbox: a running turn keeps the one it began with. The Model row
names an effort only when the session was given one.

It replaces the ⋯ sheet, the branch sheet, the bell, the model chip and the
mode dot.

## Crew and Houston

Both had their way in on the header and the ⋯ sheet this replaces (canvas 89g).
Both are off by default, and then nothing here changes.

- **Members of a crew**: the last counter, on a lead with at least one member.
  It is the only counter with a ›, because it opens a screen. A member that
  waits does not change it: its request stands above the composer.
- **Houston**: a row fixed under what scrolls in Session details, because it is
  not about this session. While no Mac can answer, it is dimmed and says so.
- **End** on a lead reads *End crew…*. The canvas also draws Clear and Hand off
  there; a lead has neither, as [[2026-12-29-crew-design]] decides.

## Where it differs from the canvas

- **Line changes turned off.** The canvas links to the switch. The phone has no
  such switch, so the row names the place on the Mac and opens nothing. The Mac
  sends the same when it has nothing to report yet, so the row says when the
  changes show, not that they are off.
- **No pull request.** The row is left out. The phone cannot tell "none" from
  "not looked for".
- **Number of files changed.** The Mac does not send it. The row says what the
  lines are counted against and how many are not committed.
- **Media** has a tile only when the session has any, as before.
- **Actions the canvas does not draw** stay, as outlined buttons: Try again,
  Start without a worktree, Copy first prompt, Move to the main checkout, Take
  over and Discard.
- **Alert** names the step under its number, and leaves out steps already done.
- **Words** for the modes and for the cost of a model switch are the ones the
  desktop uses.

## Scope

- **For whom**: everyone who opens a session on the phone.
- **Where it lives**: on by default, in place of the old header. Keeping both
  would keep the crowding it removes.
- **What someone notices after updating**: ⋯, the bell, the model and the mode
  are gone from the top; the title has a ▾. The project and the tag's colour
  are gone from the top too, and so is the sign that an alert is armed. All three
  are in Session details, and the session list shows them. That is the point of
  the change: the top says only which session it is and what it is doing.
  Nothing that could be done before is lost.
- **What can be set**: nothing.

## The phone

Phone only. The desktop's header has the width for what it shows. It asks the
Mac for nothing new, so it works against every Mac the phone supports; a
feature an older Mac lacks leaves out its row or counter, as before. It ships
over the air.
