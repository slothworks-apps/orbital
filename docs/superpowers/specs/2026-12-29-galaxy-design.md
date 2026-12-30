---
id: 2026-12-29-galaxy-design
title: Galaxy — several sessions folded into one body on the map
status: draft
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

"Galaxy" is a working name: the Desk theme has none, so the word used in
the interface is still open.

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
- It is built before Crew and is useful without it.

## Proposed while writing this spec

- **Name.** A galaxy has a name the user can change; it starts with the
  name of its oldest session.
- **State.** The first that holds for any session in it: waiting for the
  user, working, done, idle. It says how many sessions it holds.
- **Opening it** shows its sessions with their states; choosing one opens
  its usual panel. A session opened from a list or a notification opens
  directly.
- **Lists, search and notifications** keep every session. The session list
  may group them, but hides nothing.
- **One at a time.** A session is in one galaxy at most.
- **Small galaxies.** Down to one session, the galaxy dissolves.
- **Ending.** Ending a session works as today and takes it out; Undo puts
  it back. Ending the galaxy ends all its sessions, asks first when one is
  working or waiting, and has one Undo. Ungroup only dissolves it.
- **Tags.** Its place on the map follows the tag of its oldest session. A
  tag filter keeps a galaxy visible when any session in it matches.
- **Automatic grouping** has a switch beside the feature's own, on by
  default. It applies to sessions started after the feature is on. A
  session the user took out is not put back.
- **Terminal sessions** can be in a galaxy: it only shows them. Its End
  leaves them alone and says so.
- **Storage.** A `galaxies` table and a nullable galaxy on the session.
  Transcripts are not touched.

## Out of the first version

- Sessions of several devices in one galaxy.
- A galaxy inside a galaxy.
- Folding a whole tag cluster.

## Scope

- **Who it is for:** anyone who runs more than one session per task.
- **Where it lives:** Settings → Experimental → Galaxies, off by default.
- **What someone updating notices:** nothing until they turn it on.
- **What can be set:** the feature and automatic grouping.
- **Turning it off:** every session is its own planet again; the galaxies
  are kept for when it is turned back on.

## Phone

Left out of the first version. The phone shows a list, not the map, and
the list keeps every session, so nothing is lost there. Grouping its rows
comes with Crew, which needs it.

## Platforms

Nothing in the shell. A shortcut, if the design asks for one, goes through
the keymap's modifier mapping.

## Design

Not designed yet: the body in Planets and Desk, making a galaxy, looking
inside and taking a session out belong to Claude Design.

## Testing

- The galaxy's state from the states of its sessions.
- Automatic grouping, including a session that was taken out.
- Dissolving, ending and undoing.
