---
id: an-armed-ring-and-the-ordinary-notification-both-sound
title: An armed ring and the ordinary notification both sound for one moment
status: backlog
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

Let the armed ring take the ordinary notification's place for the moment it
rings for: when a ring is due for a session's status change, the ordinary
notification for that same change is not posted, on the phone and on the Mac.
