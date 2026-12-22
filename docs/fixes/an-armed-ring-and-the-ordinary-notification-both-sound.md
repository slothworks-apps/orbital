---
id: an-armed-ring-and-the-ordinary-notification-both-sound
title: An armed ring and the ordinary notification both sound for one moment
status: done
type: fix
domain: mobile
related:
  - 2026-12-21-armed-alert-design
tags:
  - mobile
  - notifications
  - armed-alert
---
# An armed ring and the ordinary notification both sound for one moment

## What happens

An armed ring posts its own notification on its own channel
(`web/src/mobile/alert/ring.ts`), apart from the session's ordinary
notification. With "Needs input · sound" on and "It stops working" armed on
the same session, a session that stops on a question puts two rows in the
phone's shade, each with sound, back to back. The Mac likewise shows its
ordinary notification beside the armed sound.

## Why it matters

`docs/why-orbital.md` → Silence by default rules out notifications that pile
up. One moment should make one sound.

## Fix

Done in the 2026-12-21 release. A ring stands in for the session's ordinary
notification within `RING_REPLACES_MS` of it (`RingReplaces` in
`shared/src/alerts.ts`), in either order:

- the Mac skips the ordinary notification after a ring and closes one it
  showed just before;
- a connected phone does the same in its shade;
- for a phone that is not connected, the Mac sends no ordinary wake after an
  alert's wake. An ordinary push that already went out before the alert's
  cannot be taken back; it is silent.
