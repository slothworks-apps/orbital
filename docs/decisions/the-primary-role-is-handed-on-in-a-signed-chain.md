---
id: the-primary-role-is-handed-on-in-a-signed-chain
title: The primary role is handed on in a signed chain inside the same group
status: in-force
type: adr
domain: remote
related:
  - the-group-has-one-primary-device
  - transfer-the-primary-role
  - 2026-11-30-hand-over-the-primary-role-design
tags:
  - remote
  - security
---
# The primary role is handed on in a signed chain

## Context

The group's id was the primary's id, and the primary was always the founder
([[the-group-has-one-primary-device]]). Replacing that Mac meant dissolving
the group and pairing every device again. The primary has to be able to
hand its role to another member while it is still alive, without letting a
stolen member take the role.

## Decision

The group keeps its id and founding. The roster document carries
`handovers`: each entry names the next primary and the version from which
it holds the role, and is signed by the primary it replaces. The primary
now is the last entry's `to`, or the founder (`primaryOf`).

- **Checking.** A member checks the chain from the founder: each entry
  signed by the primary before it, at growing versions no later than the
  document's. The document itself is signed by the primary in force before
  its own version. So the old primary signs the version that hands over,
  and the new primary signs every version after it.
- **Only growing.** A document is taken only when its chain begins with
  the chain of the document held. An old primary cannot sign the group back
  to itself for anyone that has seen the hand-over.
- **Old signatures hold.** A document with no hand-over is signed over the
  bytes it was signed over before (`orbital-roster-v5`). With hand-overs the
  tag is `orbital-roster-v6`.
- **The new primary must know it.** The server hands the role only to a
  member that is online and whose hello named `handover`.
- **The old primary stays a member.** Removing it, or letting it leave, is
  a separate step.

## Ruled out

- **A successor group.** The old primary would sign a last version that
  points to a new group the new primary founds, and every member would move
  to it. The group id stays equal to the primary's id, but the group's id
  changes for every member. That resets the shared settings' stamps
  (`joinsGroup`), breaks the phone's stored group against its pairing
  (`reconcileGroup`), and leaves every member that missed the move in a
  group no one signs any more. Keeping the group and moving only the role
  touches far less.
- **A hand-over the new primary signs first.** It needs the new primary
  awake for the change to be made at all, and adds a message type. The old
  primary signing alone is enough, because the server only hands the role
  to a member online with the `handover` capability.
- **Descriptions only from the current primary.** It would drop the names
  the old primary gave to devices that never describe themselves (a shipped
  phone). Descriptions by any primary of the chain count, but the current
  primary's outranks an earlier one's whatever its date, so an old primary
  cannot override it (a description also carries `links`). A device's own
  description beats both.

## Consequences

- Every place that read `doc.group` as the primary reads `primaryOf(doc)`.
  `group` is the group's id and no longer names its primary.
- The chain grows by one entry per hand-over and is bounded by
  `ROSTER_MAX_HANDOVERS`, so a full roster still fits one frame.
- A member on a version from before hand-overs does not read a document
  with hand-overs. It keeps the last version it read and catches up after it
  updates.
- A stolen old primary can split off, for good, a member that slept
  through the hand-over and hears from it first: it signs a fork that
  member takes, and the member then refuses the real chain. Members that
  took the hand-over refuse the fork. This is worse than a removed device,
  which can sign nothing a member takes, so an old primary is retired only
  after the members have caught up (spec → Known limits).
