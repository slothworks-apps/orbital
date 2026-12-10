---
id: planet-label-missing-after-load
title: A planet comes up with no name under it, and keeps it that way
status: done
type: fix
domain: web
tags:
  - space-map
---
# A planet comes up with no name under it, and keeps it that way

Now and then one planet on the map had no title and no second line under it,
while every other planet had both. It did not depend on the device the
session ran on, its state or its tag, and reloading could move the problem
to a different planet or make it go away.

## What the page held

The planet's label overlay was in the document, positioned under the planet
and moved every frame, but empty. Its React root still held the label: the
root's tree had the `div` with the title in it, and that `div` was detached
from the document. Something had cleared the container under a live root.

What cleared it was React itself. A root's first commit empties its
container (`clearContainer`) before it draws, and this commit came from a
second root on the same element.

## Why there were two roots

drei's `<Html>` appends its overlay to `portal`, else `events.connected`, else
the canvas's parent node, and creates its React root in a layout effect that
depends on that target. R3F connects the canvas's events after the scene's
first commit, so every `<Html>` mounted in that commit saw the canvas's parent
node first and the event target (a different `div`) a moment later. Each one
then dropped its root and created a new one on the same element.

Neither root had committed yet. The old root's unmount and the new root's
render are both scheduled, and when the old root's first commit lands after
the new root has drawn, it clears the new root's content. Nothing re-mounts
the root afterwards: later renders update a tree React believes is on
screen. Which overlay loses depends on how the commits interleave, which is
why it was one planet, sometimes, and a different one after a reload.

## The fix

`web/src/map/MapHtml.tsx` wraps `<Html>` and mounts it only once
`events.connected` is set, and an overlay with its own `portal` also
waits for the portal's element. The
target then stays the same for the overlay's whole life, and drei creates one
root per element. The element it ends up in is the one drei settled on
before, so stacking and event bubbling are unchanged. Every `<Html>` on the
map goes through it.

## How it was found

The running app loaded in headless Chromium, with the overlays dumped from
the page. An init script logged every removal from a root container with its
stack, and a build with logging in drei's root effect showed all overlays
created twice, first on the canvas's parent and then on the connected
element. With the fix, every overlay is created once and none is empty.
