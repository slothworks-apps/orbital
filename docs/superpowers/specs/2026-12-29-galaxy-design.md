---
id: 2026-12-29-galaxy-design
title: Galaxy — several sessions folded into one body on the map
status: done
type: spec
domain: map
related:
  - 2026-12-29-crew-design
  - 2026-09-30-a-session-spawns-sessions-design
  - 2026-09-18-tag-clusters-design
  - a-session-ends-only-when-the-user-ends-it
tags:
  - map
  - sessions
  - experimental
---
# Galaxy

The interface says **Group**. "Galaxy" stays the name of this document and
of the drawing in the Planets theme; the Desk theme draws a stack.

## Why

One task often takes several sessions, and a session can start more of
them. Each is a planet, so the map soon shows more bodies than tasks. A
galaxy folds the sessions of one task into one body.

It changes only how sessions are shown. A crew
([[2026-12-29-crew-design]]) is built on it later and adds a lead, roles
and rules.

## Agreed

- A galaxy holds ordinary sessions. The user opens and writes to each one
  as today; none of them leads.
- It means one task and does not depend on tags. A tag is usually wider.
- The user makes one from sessions on the map, adds to it and takes any
  session out again.
- When a session starts another with `spawn_session`, both end up in one
  galaxy: the parent's, or a new one when it has none.
- Ending a galaxy always asks first, whatever its sessions do, and has one
  Undo afterwards. Undo brings back the sessions, not a turn that was cut
  off.
- It is built before Crew and is useful without it.

## How it works

- **Who is in one.** A session keeps its galaxy when it ends. A galaxy is
  what its sessions that have not ended make of it, and it shows from two
  up. So ending a session takes it out, the last but one dissolves it, and
  an Undo puts everything back, with nothing remembered for it.
- **One at a time.** A session is in one galaxy at most. Adding it to
  another moves it.
- **Name.** Made by hand, it is named after the branch its sessions share,
  else the first session with a title, else the folder. One a spawn made
  takes the parent's name. The user can change it anywhere it is shown.
- **State.** The first that holds for any session in it: needs input,
  working, done, idle. A launch that failed counts as needs input, a turn
  that was cut off as done. The body shows no count; hovering tells it.
- **Making one.** ⇧-click sessions and press Group (⌘G), hold one over
  another for half a second and let go, or *Add to group* in a session's
  menu. The new name is a field until Enter. On the Desk a card is dropped
  on a card or a stack, without the wait: a card there has nowhere else to
  be dropped but the drawer.
- **Opening it** shows its sessions alone, with a bar above them. A jump
  leads in and out on Planets; the cards spread on the Desk. Escape
  finishes the jump, closes an open session, then goes back.
- **Taking out.** *Take out of group* in the session's menu, or dragging it
  to the edge of the map inside. The rest of the group stays put.
- **Lists, search and notifications** keep every session. In the sidebar a
  group is one row that unfolds; a search finds each session by itself, and
  opening a session of a group unfolds its row. A pinned session is under
  PINNED.
- **Tags.** Its place and hue follow the tag most of its sessions have. It
  is dimmed only when no session in it matches the filters.
- **Automatic grouping.** A session started inside a galaxy always joins
  it. A switch, on by default, decides only what happens when a session
  outside any galaxy starts another. A session the user took out by hand
  (`ungrouped_at`) starts no group again.
- **`/clear`.** The session that takes the place of an ended one takes its
  place in the galaxy.
- **Terminal sessions** can be in a galaxy: it only shows them. End group
  leaves them alone and says so.
- **Providers.** A galaxy asks nothing of the agent that runs a session, so
  Claude and Codex sessions mix in one.
- **Devices.** Only this device's sessions are grouped here. Each device
  keeps its own galaxies.
- **Archipelago** draws no groups: it is not maintained.
- **Sessions cannot make or change groups.** They join one by being
  started from it. The group operations are not offered to them.

Storage: the `galaxies` table, and `galaxy_id`, `ungrouped_at` on the
session. Transcripts are not touched.

## Out of the first version

- Sessions of several devices in one galaxy.
- A galaxy inside a galaxy.
- Folding a whole tag cluster.

## Scope

- **Who it is for:** anyone who runs more than one session per task.
- **Where it lives:** Settings → Experimental → Groups, off by default. It is
  the base of Crew and may still change with it; it can move to Labs once
  the crew stands on it.
- **What someone updating notices:** nothing until they turn it on.
- **What can be set:** the feature, and under Sessions automatic grouping.
- **Turning it off:** every session is its own planet again; the galaxies
  are kept for when it is turned back on.

## Phone

Left out of the first version. The phone shows a list, not the map, and
the list keeps every session, so nothing is lost there. Grouping its rows
comes with Crew, which needs it.

## Platforms

Nothing in the shell. ⌘G goes through the keymap's modifier mapping, so it
is Ctrl+G on Windows and Linux.

## Design

Claude Design artifact `KFq2bwF8pqjf3W8BWNetG9`, file
`project/Feature - Galaxy.dc.html`, artboards 85a–85j: the inside and its
bar 85a, the body 85b, the jump 85c, making and taking out 85d, the spawn
setting 85e, twelve sessions and the sidebar 85f, the Desk 85g, End group
85j.

Settled since the first draft: a ring of ticks says that something in the
galaxy works, so running and idle differ without motion or colour; End group
asks (85j); a group whose sessions all ended fades out where it stands, so
no grey body stays.

Not drawn, decided while building:

- *Add to group* and *Take out of group* in a session's menu, and the
  picking that *New group…* starts, where a plain click picks.
- A picked card on the Desk and a picked row in the sidebar have a light
  edge. The corners of a picked planet are 85d's.

## Testing

- The galaxy's state from the states of its sessions.
- Automatic grouping, including a session that was taken out.
- Dissolving, ending and undoing.
