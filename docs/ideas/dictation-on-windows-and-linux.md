---
id: dictation-on-windows-and-linux
title: Dictation on the Windows and Linux desktop
status: backlog
type: idea
domain: composer
related:
  - 2026-12-29-voice-dictation-design
  - 2026-12-12-windows-and-linux-desktop-design
  - dictation-fetches-its-transcriber
tags:
  - composer
  - labs
  - windows
  - linux
---
# Dictation on the Windows and Linux desktop

Dictation runs on the Mac only. On Windows and Linux, Labs says dictation is
for the Mac for now. `GET /api/dictation` reports it unavailable, so a phone
that sends to such a server does not offer the mic either.

What it would take:

- **A transcriber built for x64 Linux.** The `whisper-server` workflow
  (`.github/workflows/whisper-server.yml`) builds the macOS arm64 binary
  only. It would add a Linux x64 build, CPU or Vulkan, and the server would
  pin a hash and a size per platform in `server/src/dictation/assets.ts`.
  The Windows desktop runs its server inside WSL, so the same Linux binary
  serves Windows too.
- **Speed without Metal.** large-v3-turbo on a CPU is several times slower
  than on Apple silicon. A smaller default model, or a GPU build, may be
  needed before the wait feels acceptable.
- **The mic in the window.** The shell on Windows records through Chromium
  as the Mac does. The audio goes to the server over the API, so crossing
  into WSL needs nothing new. Linux needs no entitlement.
- **Availability.** `dictationAvailable` would need a branch per platform,
  and the Labs row would drop its Mac-only line.

Worth doing once someone uses the Windows or Linux desktop as their main
Orbital, and the Mac build has shown that dictation earns its place.
