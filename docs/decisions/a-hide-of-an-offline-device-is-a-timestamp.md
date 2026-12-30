---
id: a-hide-of-an-offline-device-is-a-timestamp
title: A hide of an offline device is a timestamp, not a flag to clear
type: adr
status: in-force
domain: remote
related:
  - 2026-12-30-hide-offline-sessions-design
  - device-federation
tags:
  - remote
  - web
---
# A hide of an offline device is a timestamp, not a flag to clear

Sessions of an offline device can be hidden until the device is back. Something
has to end the hide when it returns, also when no window is open at that moment.

## Decision

A hide stores only when it was made. It holds while the device is offline and
its `asOf`, when it was last heard from, is not later than the hide. A device
that came back and left again has a later `asOf`, so the hide is over without
anyone having ended it. Hides that are over are dropped at the next write.

## Ruled out

- **A flag the web app clears when the device comes online.** With no window
  open the return is missed, and the sessions stay hidden the next time the
  device goes offline.
- **A flag the server clears.** It works, but the server would have to know
  about something only the screen uses, and publish the change.
- **Keeping it in the window's memory, as the chips are.** A restart would bring
  every hidden session back.
- **Making the chip itself last until the device is back.** The chip is a filter:
  it works on devices that are online too, keeps the places on the map, and stays
  as it was left. It also knows only whole devices, not one session.

## Consequence

`asOf` has to move only when the device was really heard from. A failed read of
the device's list keeps the old date (`FederationService.seedFailed`), so the
hide survives it.
