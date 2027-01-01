---
id: a-planet-keeps-its-place
title: A planet keeps its place on the map
type: adr
status: in-force
domain: web
related:
  - separation-rests-at-the-outline
  - clumps-pack-loosely-offset-not-in-a-grid
  - custom-spring-sim-over-d3-force
  - retag-migration-motion
tags:
  - space-map
  - simulation
  - motion
---
# A planet keeps its place on the map

## Context

When one session of a tag asked something, finished or started an agent, the
other planets flew across the clump, often left to right, and back again a
moment later. A new session did the same. The springs were not at fault: they
went where they were sent. The places they were sent to were worked out from
nothing on every change.

- **Slots.** `packSlots` placed each planet in the best of many spots round
  the ones before it. A pill a few px wider changed which spot was best for
  one planet, and so for every planet after it.
- **Order.** A planet's start on the layout's spiral is its index among the
  session ids. Ids are random, so a new session landed in the middle of the
  order and renumbered the rest.
- **Homes.** `clusterAnchors` spaces all tags evenly on one circle whose size
  follows the largest clump. A new tag, or one clump growing, moved them all.
- **The trash and the suns** follow the size of that whole field.

Measured through the real scene model, 2 to 8 planets in a tag, the furthest
any other planet ended from where it stood, in world units (a planet is 2
across):

| what happened to one session | before | after |
|---|---|---|
| it asks, then is done | 0–27, each way | 0–1.1 once, then 0 |
| two agents start, then end | 14–31, each way | 0–1.3 once, then 0 |
| idle, then working | 1–32, each way | 0 |
| it joins the tag | 7–33 | 0 |
| a new tag appears | 9–31 | 0 |

## Decision

The layout remembers. A change moves what it touches and nothing else.

- **A body keeps its slot**, an offset from its clump's home (no longer from
  the barycentre, which moved with every body's size).
- **Growing** parts only the boxes that now overlap, by the shortest way out.
  Of three orders of giving way, the one that moves the clump least is taken.
- **Shrinking moves nothing.** A session going back and forth between two
  states makes room once.
- **A newcomer** looks for a free place round the bodies that are there, clear
  of the neighbouring clumps too.
- **Leaving** moves the rest only when a planet is left further than a whole
  box out on its own; it slides straight in.
- **A clump keeps its home** unless its stored anchor moves (a drop) or
  another clump needs the room. The automatic circle only says where a new
  clump starts.
- **The trash and the suns' default row stay** until a clump rests within the
  trash's reach, or the field has shrunk well inside it (`placeCorner`).
- **Bodies do not push each other.** Every one has a place clear of the rest,
  so they meet only on the way there or under a clump in hand, and pass over
  one another. Keeping the push for bodies at rest was tried: a clump held over
  another shook for as long as it was held, pushed off and sprung back by
  turns. The contact of [[separation-rests-at-the-outline]] is gone; its
  distances are what the layout packs by.
- **Letting go of a planet leaves it where it was put.** The stored home is
  the release point less the planet's own slot. Slots are measured
  from the clump's middle, which is where the next launch centres it.

The sizes set in Appearance are the exception: changing one packs every clump
afresh, or they would stay as loose as the largest size left them.

## Alternatives

- **Slower or softer springs.** The same trips, for longer.
- **Always keep room for the widest pill.** Cures pills only, and makes every
  clump looser for good. Moons and newcomers would still re-pack it.
- **Order the spiral by when a session started.** Cures joining only.

## Consequences

- The layout depends on what has happened, not just on what is there. After a
  reload the same sessions are packed afresh and may stand elsewhere. Places
  are not stored.
- Clumps get looser over a long run: after hundreds of random changes the map
  takes typically 1.2–1.6 times the area of a fresh packing, with nothing
  overlapping (`mapcalm.test.ts`).
- The phone has no space map, and the Desk places its cards without this
  simulation; neither changes.
