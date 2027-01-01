---
id: 2027-01-01-places-on-the-map-design
title: Planets keep their places, and can be put where you want them
type: spec
status: active
domain: web
related:
  - a-planet-keeps-its-place
  - 2026-09-18-tag-clusters-design
  - 2026-12-29-galaxy-design
  - 2026-11-02-fit-a-tag-design
tags:
  - space-map
---
# Planets keep their places, and can be put where you want them

## Why

A map is worth having because you remember where things are. Since
[[a-planet-keeps-its-place]] planets hold still while Orbital runs, but a
restart packs them afresh, and nobody can say where one planet should stand:
dragging it moves its whole tag.

## Where it lives

Settings → Experimental → Planets keep their places (`map_own_places`), off by
default. Off, the map is as [[a-planet-keeps-its-place]] leaves it and a drag
moves the whole tag. It is tried in real use first; then it either becomes how
the map works or goes.

The two behaviours are two modules with the same functions: `simulation.ts` and
`ownPlaces.ts`. `SpaceMap` picks one and starts afresh when the switch changes.
They share what does not depend on the layout. When it is decided, one of them
is deleted; a branch inside every function of one module would have to be
untangled instead.

## What changes with it on

### Dragging a planet moves that planet

- It stays exactly where it is let go, far from its tag too, and none of its
  tag comes along.
- The others make room, of whatever tag, each by the shortest way and only as
  far as their outlines need. What is in your hand has the right of way.
- When something grows later, planets placed automatically give way before
  ones you placed.
- Held over another for half a second and let go, it makes a group (with Groups
  on), and the group stays there. Let go in the trash it ends; within the
  trash's reach it goes back.

### Dragging the tag's name moves the tag

- The tag keeps its shape and the others make room for it. A click on the name
  still frames the tag.
- A tag never ends anything: let go over the trash, it goes back.
- The name stands centred over all of the tag's planets. It follows where they
  belong, not where they are on their way, and slides to a new spot.

### Planets stand closer

- Distances are kept by shape: the planet with its moons, its label and its
  pill, each a box of its own (`bodyParts`). The one box round them all left a
  label's width of nothing on both sides of every planet.
- Outlines are measured at zoom 60, where the map is read, not at 20. Labels
  keep their size on screen, so at 65 % planets stood some 430 px apart; now
  about 220 to 290. A tighter map is fitted closer, so eighteen sessions fitted
  into a 1440 px window still have no labels touching. Zoomed out past the fit,
  labels can touch.
- Every planet that has not ended keeps the room of one orbit, so its first
  agents move nobody. More orbits than that can push the neighbours once.

### Places survive a restart

- Where every planet and tag stands is kept, the ones not on the map included:
  a session brought back stands where it stood, if the spot is free.
- Changing tag drops the place. A tag's stored anchor moved elsewhere takes its
  planets along.
- Switching the setting off and on again arranges the map afresh.

## Where places are stored

While it is an experiment, in the browser's own storage (`placesStore.ts`), so
trying it adds nothing to the database that would have to be migrated away. Two
windows open at once each keep their own picture; the last to write wins.

Promoted, they go to a table of their own on the server (`map_places`), not to
the settings: settings are shared across a device group, and a write per planet
does not belong there. That change also needs "Arrange planets" as a control of
its own in place of the switch.

## Scope

- For: everyone who uses the space map with more than a few sessions.
- Lives: Experimental.
- An existing user notices: nothing until they turn it on.
- Can be set: the switch.

## Phone

Left out: the phone has no space map.

## Design

No new visuals. Needed from Claude Design before it is promoted: the tag's name
under the pointer and in hand, and where "Arrange planets" sits.

## Trying it

`/sandbox/cluster/play` is the map with fake sessions and buttons that make
things happen.
