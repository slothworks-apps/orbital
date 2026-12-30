---
id: 2026-12-30-hide-offline-sessions-design
title: Hide the sessions of an offline device until it is back
type: spec
status: done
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
- History alone has no Hide. An ended session takes no place on the map, so it
  goes only along with Hide all. Whoever wants a device's whole list gone while
  one or none of its sessions is live turns its chip off.
- What is hidden leaves the map and the whole sidebar: PINNED, ACTIVE and
  HISTORY. Hide all takes the device's ended sessions too. On the map it fades
  out where it stands and the other bodies then close up. This differs from a
  chip turned off, which keeps the places.
- A panel open on a hidden session closes. A detached window stays, without the
  Hide button.
- Nothing is done to the session itself.

## How it comes back

- By itself, once the device is online. When the device leaves again its
  sessions stay shown until they are hidden again.
- Earlier, through the device's chip. It shows a closed eye and how many
  sessions that have not ended are hidden. It keeps its fill while others of the
  device are still shown and loses it once none is. A click shows all of them;
  the next one turns the chip off as before.
- Undo in the notice right after hiding. It also opens the panel the hide
  closed, unless another session was opened meanwhile.

With the sidebar collapsed there is no chip: the way back is to open it.

A laptop that wakes in its sleep and connects for a moment ends the hide. That
is accepted: it was online.

## Scope

- **For whom:** anyone with more than one device in a group.
- **Where it lives:** on by default. It is an action that does nothing until used.
- **What an existing user notices:** on an offline device's session, Hide where
  the greyed-out Clear and End were. A terminal session, which never had those
  two, gets Hide as well.
- **What can be set:** nothing.

Every window of the app follows a hide at once. A browser beside the desktop app
shows it after a reload, and neither writes over the other's: each change is made
to the value the server holds.

The hides are kept per device, in the setting `hidden_offline_sessions`. They
survive a restart and are not shared with the group.

## Phone

Left out on purpose. The phone has no map, and what a sleeping Mac last sent
is often the only thing it can show. Its own device chips still filter the list.

## Design

Canvas `Feature - Hide offline sessions`: 87a the whole flow, 87b the header
button and its glyph, 87c the menu row, 87d the dialog, 87e the device chip, 87f
the notice, 87g beside the Desk, 87h the light themes. The dialog keeps the shell
of End's and the notice that of every feedback toast.
