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
  report, as the read-out did. A terminal session has no ring.
- **Row 2**: the state, then the counters: progress or the harness step,
  subagents with background tasks, notes. Each is an icon and a number, opens
  its own sheet, and is missing when there is nothing to count.
- Only the title is ever cut. When the state and the counters do not fit side
  by side, the counters take a line of their own.
- One permission mode leaves a mark beside the title: the one that skips every
  check. The user answers differently when nothing will ask before running.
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

It replaces the ⋯ sheet, the branch sheet, the bell, the model chip and the
mode dot.

## Where it differs from the canvas

- **Line changes turned off.** The canvas links to the switch. The phone has no
  such switch, so the row names the place on the Mac and opens nothing.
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
  are gone from the top; the title has a ▾. Nothing that could be done before
  is lost.
- **What can be set**: nothing.

## The phone

Phone only. The desktop's header has the width for what it shows. It asks the
Mac for nothing new, so it works against every Mac the phone supports; a
feature an older Mac lacks leaves out its row or counter, as before. It ships
over the air.
