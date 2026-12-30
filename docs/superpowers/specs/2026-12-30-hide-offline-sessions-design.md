---
id: 2026-12-30-hide-offline-sessions-design
title: Hide the sessions of an offline device until it is back
type: spec
status: active
domain: remote
related:
  - a-hide-of-an-offline-device-is-a-timestamp
  - 2026-10-16-device-group-design
  - 2026-10-24-session-context-menu-design
  - device-federation
tags:
  - space-map
  - sidebar
  - remote
---
# Hide the sessions of an offline device until it is back

A device that goes offline keeps its sessions on the map, dimmed. While it
stays away for long they are only in the way. Its chip in the sidebar can be
turned off, but it stays off once the device is back, and a reload turns it on
again.

## What it does

- **Hide** is on the context menu (map and sidebar) and in the detail header,
  for a session that has not ended, on a device that is offline and has a chip.
  It takes the place of Clear, End and Discard, which that device would have to
  carry out. Their shortcuts are off meanwhile.
- When it is the device's only session that is not ended, it is hidden at once.
  With more, a dialog offers **Hide this one** (⏎) and **Hide all N**.
- What is hidden leaves the map and the whole sidebar: PINNED, ACTIVE and
  HISTORY. Hide all takes the device's ended sessions too. On the map it fades
  out where it stands and the other bodies then close up. This differs from a
  chip turned off, which keeps the places.
- A panel open on a hidden session closes. A detached window stays.
- Nothing is done to the session itself.

## How it comes back

- By itself, once the device is online. When the device leaves again its
  sessions stay shown until they are hidden again.
- Earlier, through the device's chip. It reads as off after Hide all, and says
  `2 hidden` when some were hidden one by one. A click shows all of them.
- Undo in the notice right after hiding.

A laptop that wakes in its sleep and connects for a moment ends the hide. That
is accepted: it was online.

## Scope

- **For whom:** anyone with more than one device in a group.
- **Where it lives:** on by default. It is an action that does nothing until used.
- **What an existing user notices:** on an offline device's session, Hide where
  the greyed-out Clear and End were.
- **What can be set:** nothing.

The hides are kept per device, in the setting `hidden_offline_sessions`. They
survive a restart and are not shared with the group.

## Phone

Left out on purpose. The phone has no map, and what a sleeping Mac last sent
is often the only thing it can show. Its own device chips still filter the list.

## Design

Not drawn yet. The dialog follows End's; the eye glyph, the menu's words and
the chip's `2 hidden` are stand-ins until Claude Design draws them.
