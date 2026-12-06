---
id: people-share-workers-through-a-guest-link
title: People share workers through a guest link to the host, never by joining a group
status: draft
type: adr
domain: remote
related:
  - 2026-12-06-sharing-workers-design
  - workers-run-as-fresh-sessions-on-their-home-device
  - the-group-has-one-primary-device
  - every-member-reaches-one-literal-allowlist
tags:
  - workers
  - remote
  - security
---
# People share workers through a guest link

## Context

A worker on a VPS can serve a team: two people who both use Orbital want
to follow it, and sometimes both edit it
([[2026-12-06-sharing-workers-design]]). Everything in Orbital that
crosses devices assumes one person: a group shares settings and every
session, a device belongs to one group, and every member reaches one
allowlist ([[every-member-reaches-one-literal-allowlist]]).

## Decision

Another person reaches a shared worker through a **guest link**: a relayed
channel between the worker's host and one of their devices that makes no
one a member.

- It carries only the workers shared with that person, in the role given
  per worker (watcher or editor), checked route by route against a
  separate literal guest allowlist.
- No roster, shared settings or session federation crosses it.
- The guest's device passes the shared workers on to the rest of its own
  group, which is the only two-hop path, and only for guest routes.

Ruled out: letting the other person's devices join the owner's group with
grants turned down. It is cheaper, but it makes a group two people, mixes
their devices in one roster and shared settings, and leaves the boundary
to grants someone has to keep switched off.

Still open: a **team group** beside each person's own group, sharing only
team things. It fits a team that grows past two people and one host
better, at the cost of more than one membership per device; the spec's
Open questions decide between it and the guest link before part 2 is built.

## Consequences

- A second kind of relayed link to store, pair, show and revoke.
- An editor can make the host do anything its credentials allow; the role
  is offered with that said, and fields that move a worker elsewhere on the
  host stay the owner's.
- Runs of a shared worker are billed to the host's Claude login.
