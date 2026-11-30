---
id: 2026-11-30-hand-over-the-primary-role-design
title: Hand the primary role of a device group to another member
type: spec
status: active
domain: remote
related:
  - transfer-the-primary-role
  - the-primary-role-is-handed-on-in-a-signed-chain
  - the-group-has-one-primary-device
  - device-group
  - 2026-10-16-device-group-design
tags:
  - remote
  - security
---
# Hand the primary role to another member

## The problem

Only the group's primary adds and removes devices
([[the-group-has-one-primary-device]]). The primary is the device that
founded the group, and until now that role stayed with it for good. Someone
replacing that Mac had to dissolve the group on the old Mac, found a new one
on the new Mac, and pair every device again, the phones included.

## What changes for the user

On the primary, Settings → Devices shows **Make manager** on every member
row that can take the role: a Mac or a server that is online now and runs a
version that knows hand-overs. It asks in place first, as Remove does:

> Let *studio* manage this group? It adds and removes devices from now on.
> This device stays in the group as a member, and *studio* can then remove it.

After the confirm, every device lists *studio* as PRIMARY. The old primary
becomes an ordinary member: it shows "*studio* manages this group", offers
Leave instead of Dissolve, and no longer adds or removes. The new primary
can then remove it, or the old Mac can leave. The group, its pairs, its
shared settings and every phone stay as they are.

A headless server that is the primary does the same with
`orbital devices handover <name|id>`.

Moving to a new Mac is then: pair the new Mac with the old one (it joins the
group), Make manager on the new Mac's row, then remove the old Mac from the
new one.

## How it works

The decision is ADR [[the-primary-role-is-handed-on-in-a-signed-chain]].

- The roster document gains `handovers`: each entry names the new primary
  (`to`) and the version from which it holds the role, and is signed by the
  primary it replaces. The group id (`group`) stays the founder's id.
- `primaryOf(doc)` is the last entry's `to`, or the founder. Every place
  that took `doc.group` to be the primary now asks `primaryOf`.
- The primary signs the hand-over version itself (`handOverRoster`), so the
  new primary does not have to be awake for the change to be made. It
  reaches every member like any other version, from any member.
- A document is checked from the founder down the chain. A document is
  taken only when its chain begins with the chain of the document held, so
  a primary that handed its role on cannot sign the group back to itself
  for any member that has seen the hand-over.
- A document without hand-overs is signed over the same bytes as before,
  so every roster signed before this change still verifies.
- Descriptions signed by any primary of the chain still count, so the
  devices the old primary described (a shipped phone) keep their names.
- A member that was the founder and is no longer the primary may leave by a
  left notice, like any member.
- A join by the new primary's code works: the ceremony names the primary,
  and the first roster is taken when its current primary is that device,
  even though its group id is the founder's.
- `ROSTER_MAX_HANDOVERS` bounds the chain, so a whole roster still fits one
  channel frame. Past it, the group has to be founded again.

### Who can take the role

Only a member that is not a phone, is online now and whose hello named the
`handover` capability. The server refuses the rest (`offline`,
`cannot_lead`). That way the group never gets a primary that does not know
it is one: a Mac on an older version would not read the hand-over and nobody
could add or remove devices.

A member on an older version that has not updated yet does not read the new
versions. It keeps the last one it read, still works with its pairs, and
catches up after it updates, because the chain leads from the founder to
every later version.

## Scope

- **Who it is for:** anyone with a device group who replaces the Mac or
  server that manages it, or wants another device to manage it.
- **Where it lives:** on by default. It is one more action on the
  primary's member rows, next to Remove, and a CLI command. It takes no
  room until it is used, and it replaces a much worse path (dissolving and
  pairing every device again).
- **What someone already using Orbital notices after updating:** a Make
  manager button on the rows of online Macs and servers, on the primary
  only. Nothing else changes until it is pressed.
- **What can be set:** nothing. There is nothing in the hand-over that
  people would want to set differently.

## The phone

- The phone is never the primary, so it gets no Make manager. It takes the
  new versions through the shared group code (`GroupClient`, `GroupMember`)
  and stores them through `RosterStateSchema`, so it follows the hand-over
  and shows the new primary's name. That needs the shared code in the phone
  bundle: an app-version bump, over the air. No native change.
- A phone on an older bundle keeps the last version it took until it
  updates, as any member on an older version does. It keeps its pairs, so it
  keeps working with the Macs it is paired with.
- No new route reaches the phone: `/api/remote/devices/:id/handover` is not
  on the allowlist, because only the primary itself hands its role on.

## Known limits

- A member asleep through the hand-over that hears from the old primary
  before anyone else can still be told a different story by that old
  primary, if it is stolen and unlocked. This is the same exposure as a
  member asleep at its own removal (`device-group` → Known limits).
- The relay is still fixed while in a group (idea
  `move-a-group-to-another-relay`).

## Tests

- `shared/test/roster.test.ts`: the chain verifies; a member asleep through
  the hand-over takes the new primary's later version; a fork by the old
  primary is refused; a forged hand-over fails; phones, non-members and the
  chain's bound are refused; descriptions survive; the old founder leaves
  by a notice; a join by the new primary's code; a dissolve by the new
  primary.
- `shared/test/group.test.ts`: a hand-over across three members, then the
  new primary removes the old one and the group stays.
- `server/test/rosterStore.test.ts`: the chain is stored and still verifies.
- `server/test/remoteRoutes.test.ts`: only the primary, only a member, only
  while it is online.
