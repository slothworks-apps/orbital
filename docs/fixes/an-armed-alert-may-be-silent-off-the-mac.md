---
id: an-armed-alert-may-be-silent-off-the-mac
title: An armed alert may make no sound on Linux and on Windows
status: backlog
type: fix
domain: desktop
related:
  - 2026-12-21-armed-alert-design
tags:
  - desktop
  - linux
  - windows
  - armed-alert
---
# An armed alert may make no sound on Linux and on Windows

## What happens

Off the Mac an armed alert sounds only as the system's notification sound
(`alertSound: { kind: 'notification' }` in `desktop/src/lib/platform.ts`). On
GNOME a plain notification usually plays nothing; on Windows, Do not disturb
mutes the toast. Settings says it "Plays the system's default notification
sound", and the ADR `an-armed-alert-may-be-loud` promises a sound the user
can hear.

Not verified on either system: nothing off the Mac was run for the
2026-12-21 release.

## Fix

Check on Ubuntu GNOME and Windows 11 what an armed ring sounds like. If it is
silent, play a sound file directly as the Mac does (`canberra-gtk-play` or
`paplay` on Linux, a system sound through PowerShell on Windows), behind the
`alertSound` trait; otherwise say in Settings what happens there.
