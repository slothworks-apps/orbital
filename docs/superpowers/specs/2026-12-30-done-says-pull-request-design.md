---
id: 2026-12-30-done-says-pull-request-design
title: DONE says when the work is in a pull request
type: spec
status: active
domain: sessions
related:
  - why-orbital
  - what-a-session-waits-for-is-a-label
  - a-finished-turn-is-done-not-needs-input
  - branch-status-comes-from-git-and-gh-processes
  - 2026-09-30-branch-pr-and-line-changes-design
tags:
  - github
  - git
  - map
  - notifications
  - mobile
---
# DONE says when the work is in a pull request

DONE covers a session that finished one step and a session whose work is
ready to look at. With several sessions running, telling the two apart means
opening each one. The label on DONE now says which it is.

## Scope

- **Who it is for:** anyone who runs several sessions whose work ends in a
  GitHub pull request. It serves following several sessions at once: which of
  the finished ones has something to review.
- **Where it lives:** a switch beside "Pull request in the header" in the
  regular settings, off by default (`state_pull_request`). It has its own
  switch because someone who has the pull request in the header would
  otherwise find their map changed by an update.
- **What someone already using Orbital notices after updating:** nothing
  until they turn it on.
- **What can be set:** the switch. It is shared across a device group, like
  the header's.

## The label

| the session finished its turn and… | label | in the sidebar and on the phone |
|---|---|---|
| its branch has no pull request, or a closed one | `DONE` | `DONE` (the phone's list: nothing) |
| the pull request is open | `DONE · PR` | `PR` |
| the pull request is a draft | `DONE · DRAFT` | `DRAFT` |
| the pull request is merged | `DONE · MERGED` | `MERGED` |
| any of the three, and the folder has work that is not in it | `… + CHANGES` | `… + CHANGES` |

- It is a label on DONE, not a status. The size, the colour, the counts on
  the map and the grouping in every list stay those of DONE.
- "Work that is not in it" is changed or untracked files, or commits the pull
  request does not have. For an open one a commit on any remote branch counts
  as handed over. For a merged one it does not: a merged pull request takes
  no more commits, so work after the merge is in nothing, pushed or not.
- Hovering the label in the sidebar or the detail header gives the number of
  the pull request and both counts.
- `+ CHANGES` is words rather than the header's hollow ring: a symbol would
  have to be learned.
- Checks and review stay in the header. The label says what was handed over,
  not how it is doing.

## Where the value comes from

`DeliveryStore` (`server/src/git/deliveryStore.ts`) follows every session
Orbital runs that is DONE, open in a window or not. `BranchStatusStore` reads
only trees a window has open, once a minute, which is too often for every
finished session. Both ask `gh` the same way.

- Read shortly after the turn ends, on a branch switch, when the app regains
  focus, and every few minutes. An index write recounts the tree without
  asking GitHub.
- Sessions in one folder share one reading. The interval and focus readings
  go one folder after another, so many finished sessions never start as many
  `gh` at once.
- A merged pull request is not asked about again, only the tree is.
- The reading is dropped when the session starts working, asks something or
  goes to sleep. An old reading would otherwise be shown at the next DONE.
- When the header reads a different state for the same branch, the label
  takes it. Of two answers the one asked for later stands.
- An older `gh` (Ubuntu 22.04's) does not know the pull request's head commit.
  It is asked again without it, and a merged pull request then never says
  that later commits are missing.
- Switched off, nothing is spawned.

The session carries it as `delivery`, absent when there is nothing to say.

## Notifications

A finished turn's notification says `Done · PR` and so on. The notifier
already holds a finished turn for a few seconds before reporting it, and the
reading normally lands within that. If it does not, the notification says
`Done`; it is not held longer. No notification is added, and the push text the
relay sends stays neutral.

## Phone

Built for the phone in the same change. The session's header shows the short
label, because the full one squeezes the model's name beside it; offline it
shows only `WAS DONE` and the date. The list shows no word for DONE, so the
short label goes under the row's time, in place of the progress figure, and
costs no height. The value
rides on the session, so no route is added to the allowlist. An older Mac
sends no `delivery` and the phone shows DONE as before, so there is no
`MAC_FEATURES` row. The switch is on the computer, like the header's.

## What it does not do

- A pull request belongs to a branch, not to a session. Two sessions on one
  branch in one folder both show it.
- A session Orbital puts to sleep reads IDLE instead of DONE, and the label
  goes with DONE. The same happens after the server restarts.
- Terminal sessions do not get it.
- A Codex session that moved to a worktree on its own is read in the folder it
  started in, as its header is: Codex does not report the move.
- There is no label on the default branch, or without `gh`.

## Design

No new artboard: the label is text in chips and pills that exist, in DONE's
colour, and the setting is the toggle row next to it.
