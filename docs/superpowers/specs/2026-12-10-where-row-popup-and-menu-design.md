---
id: 2026-12-10-where-row-popup-and-menu-design
title: The where-row names the checkout in a popup, and its menu copies and opens
type: spec
status: done
domain: web
related:
  - 2026-09-30-branch-pr-and-line-changes-design
  - 2026-10-07-live-working-tree-design
  - 2026-11-02-bare-file-names-and-path-menu-design
tags:
  - detail-panel
  - git
  - worktree
---
# The where-row names the checkout in a popup, and its menu copies and opens

The detail header's first row — path · mark · branch · #PR · lines ·
worktree count — told a worktree from the main checkout only by its mark,
showed a path cut to its last two segments with no way to read the rest,
and could not be acted on: copying the path or opening the folder meant
going elsewhere. Canvas: `Feature - Where row`, artboards 76a–76e.

## Behaviour

- **One control.** Path, mark and branch become one where-button. At rest
  the row is unchanged — same text, marks and fold (`whereFit.ts`). Under the
  pointer it takes the #PR button's hover: fill, lifted ink, pointer.
- **The popup.** After `WHERE_POPUP_DELAY_MS` under the pointer: the row's
  mark with the checkout's kind in words (Worktree, Main checkout, No
  worktree) and what kind of it (feature branch, default branch, detached
  HEAD, being set up, not started); then, uncut, BRANCH (COMMIT when
  detached), PATH as an absolute path, MAIN for a worktree's main checkout;
  whatever the fold moved out of the row (the lines, the worktree count);
  and a footer saying what a click does. The word "worktree" lives here; the
  row keeps only the mark.
- **The menu.** A click opens it under the row's left edge, a right-click at
  the pointer: Copy path, Copy branch name (Copy commit on a detached HEAD);
  then Open in ‹editor› for each installed editor and Show in Finder. A copy
  closes the menu and brings the popup back with "✓ Copied …" in its
  footer, until the pointer leaves the button or presses elsewhere.
- **Stand-ins** ("naming…", "no worktree") get the popup with a sentence
  and no menu: there is no folder to act on.
- **Detached window.** The where-button is no-drag, like the #PR; the rest
  of the row still drags the window.

## Open in an editor

Unlike the transcript's path menu, the editors here are not the IDE
bridge's connected ones: a worktree just created is usually open in no
editor yet, and that is when opening it is wanted. The desktop app lists the
editors macOS has an app for (`desktop/src/lib/openInEditor.ts`, by URL
scheme) and opens the folder with `open -b <bundle id>`; an editor that
already has the folder open comes to the front. VS Code is the one editor
known today; the table takes more.

The server adds `main` to a worktree's git location — the main checkout's
path, from the common git dir — for the popup's MAIN line. An older Mac
leaves it out and the line is not drawn.

## Not built from the canvas

The canvas shows shortcuts in the menu (⌥⌘C, ⌘O, ⇧⌘R). They are left out:
keyboard-only operation is not a requirement here (`web/CLAUDE.md`), and a
hint for a key that does nothing would be wrong. The lines keep their
existing breakdown block in the popup instead of 76d's one-line summary.

## Scope

For everyone who works in worktrees or wants the full path. On by default,
no setting. The row at rest is unchanged, but a hover target that was quiet
before — the path, and a branch shown whole — now raises a popup after
`WHERE_POPUP_DELAY_MS`, and takes the #PR button's hover fill and pointer.
A pointer crossing the header on its way elsewhere does not wait that long;
one that rests on the path is asking about it. Accepted knowingly.

## Phone

Left out on purpose. The phone's header line has no hover, and copying a
Mac path or opening a Mac editor from the phone does nothing useful there.
The added `main` field reaches the phone on the session shape and is
ignored.
