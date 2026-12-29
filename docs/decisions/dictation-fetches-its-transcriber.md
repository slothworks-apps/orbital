---
id: dictation-fetches-its-transcriber
title: Dictation fetches its transcriber from Orbital's own release
type: adr
status: in-force
domain: dictation
related:
  - 2026-12-29-voice-dictation-design
tags:
  - dictation
  - release
---
# Dictation fetches its transcriber from Orbital's own release

## Context

Voice dictation transcribes on the Mac with whisper.cpp's `whisper-server`
(spec 2026-12-29-voice-dictation-design → Transcription on the Mac).
whisper.cpp publishes no macOS program, so Orbital has to provide one. It is
a Labs feature, off by default: most people never turn it on.

## Decision

A manual workflow (`.github/workflows/whisper-server.yml`) builds
`whisper-server` from a pinned whisper.cpp release for macOS arm64 — static,
Metal shaders embedded, not tuned to the build machine, signed ad hoc — and
publishes it as an asset of the GitHub release `whisper-server-<tag>` of the
Orbital repository. The server pins that asset's URL, SHA-256 and size in
`server/src/dictation/assets.ts` (`TRANSCRIBER`) and fetches it into
`<dataDir>/dictation/` when dictation is turned on, the same way it fetches
the model, verifying the checksum before it ever runs it. A published asset
is never replaced; a new whisper.cpp version is a new release and a new pin.

The first pin is the first whisper.cpp release whose `whisper-server` takes
`--vad` and `--vad-model`, the voice-activity detection the spec needs.

## Alternatives

- **Bundled in the DMG.** Every download pays for a feature few turn on,
  the binary needs the Developer ID signing and notarisation of everything
  else in the app, and a whisper.cpp update needs a desktop release. Ruled
  out while the fetched binary runs; it is the fallback if macOS ever
  refuses it.
- **Homebrew.** Asks the user to install Homebrew and a formula, gives no
  control over the version or the build flags, and breaks when the formula
  changes. Orbital installs nothing outside its data directory.
- **Built on the user's Mac.** Needs the Xcode command line tools and
  minutes of compiling at the moment the user wants to speak.

## Consequences

- A hardened, Developer-ID-signed parent can spawn the fetched, ad hoc
  signed binary because a file the server writes itself carries no
  `com.apple.quarantine`. Verified once with a hardened launcher signed like
  the app: the binary ran and served `/health` and a transcription. With
  the quarantine attribute set by hand it was killed at launch, so the
  server must write the file itself and never take it through a path that
  quarantines it.
- The release lives beside the desktop's releases in the same repository,
  so it must never be Latest, and it is visible to whatever reads that
  repository's release feed.
