---
id: armed-alert-sounds-of-its-own
title: Armed alert sounds of Orbital's own, bundled with the app
type: idea
status: backlog
domain: notifications
related:
  - 2026-12-21-armed-alert-design
  - an-armed-alert-may-be-loud
tags:
  - notifications
  - mobile
  - desktop
---
# Armed alert sounds of Orbital's own, bundled with the app

The armed alert (`2026-12-21-armed-alert-design`) rings with the system's
own sounds: a picked system sound on a Mac, the default notification sound
elsewhere. Nothing is bundled.

The idea: ship a couple of sounds of Orbital's own, in keeping with the map,
and offer them beside the system ones.

What it would settle:

- **Linux.** The notification there most likely makes no sound at all; a
  bundled file the app plays itself would.
- **iOS and Android.** The phone can only use the system's notification
  sound today. A sound of Orbital's own needs the file in the native shell,
  so it is a store build, not an over-the-air update.

Two candidates were picked by ear on 2026-12-21 from the Sonniss
#GameAudioGDC bundles, which are not in this repository:

- `CYBERDECK_General_UI_18.wav` — CB Sound Design, Cyberdeck (GDC 2023
  bundle, part 2 of 14), about 1.3 s.
- `UIAlert_Confirm Middle 12_RSCPC_USIN.wav` — Rescopic Sound, User
  Interaction (GDC 2024 bundle, part 6 of 9), about 1.0 s.

The bundle's licence allows using and modifying the sounds in personal and
commercial projects without attribution, and forbids selling them as they
come and using them to train AI. This repository is public, so only trimmed,
converted copies of the chosen sounds would be committed, never the
originals.

Not decided: whether to do it at all, desktop only or the phone too, and
which sound is for which moment.
