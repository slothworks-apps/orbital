---
id: dictation-fetches-its-transcriber
title: Dictation fetches its transcriber from Orbital's download bucket
type: adr
status: in-force
domain: dictation
related:
  - 2026-12-29-voice-dictation-design
tags:
  - dictation
  - release
---
# Dictation fetches its transcriber from Orbital's download bucket

## Context

Voice dictation transcribes on the Mac with whisper.cpp's `whisper-server`
(spec 2026-12-29-voice-dictation-design → Transcription on the Mac).
whisper.cpp publishes no macOS program, so Orbital has to provide one. It is
a Labs feature, off by default: most people never turn it on.

## Decision

A manual workflow (`.github/workflows/whisper-server.yml`) builds
`whisper-server` from a pinned whisper.cpp release for macOS arm64 — static,
Metal shaders embedded, not tuned to the build machine, signed ad hoc — and
uploads it to `https://apt.slothworks.io/dictation/`, a prefix in the MinIO
bucket that holds the apt repository and the Windows update feed. The
server pins that file's URL, SHA-256 and size in
`server/src/dictation/assets.ts` (`TRANSCRIBER`) and fetches it into
`<dataDir>/dictation/` when dictation is turned on, the same way it fetches
the model, verifying the checksum before it ever runs it. A published file
is never replaced; a new whisper.cpp version is a new file and a new pin.

The build adds `GGML_NATIVE=OFF`, an arm64-only target and a deployment
target to whisper.cpp's flags, so the binary runs on any Apple silicon Mac
the app supports rather than only on the build machine's CPU and OS.

The workflow uses the `S3_*` secrets the release workflow already has. The
job that compiles whisper.cpp does not get them: it hands the binary to a
second job, which only uploads and checks the public download.

The first pin is the first whisper.cpp release whose `whisper-server` takes
`--vad` and `--vad-model`, the voice-activity detection the spec needs.

## Alternatives

- **A release of Orbital's repository.** The desktop's updater reads that
  repository's release feed, and on the experimental channel it takes the
  newest release whatever its tag, so a whisper-server release there would
  send experimental Macs looking for an update that is not in it and stop
  their updates until the next desktop release.
- **Releases of a repository of its own.** The first plan. It asks for
  another repository and another token to keep, for one file; the bucket and
  its key were already there.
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
- Turning dictation on needs `apt.slothworks.io` to be up, once per Mac. A
  transcriber already downloaded keeps working without it.
- **whisper-server takes no key.** At the pinned commit
  (`WHISPER_CPP_SHA`, v1.7.6) `examples/server/server.cpp` has no API key
  or bearer check and listens on TCP only, no Unix socket; it also answers
  every request with `Access-Control-Allow-Origin: *`. So any web page open
  in the user's browser that found the port could post to `/inference` and
  read the answer, or call `/load` to swap the model. What it does have is
  `--request-path`, a prefix every route sits under (`/inference`, `/load`,
  `/health`, the HTML form at `/`); anything else is a 404. The engine
  starts each process under a random path of `SECRET_BYTES` random bytes,
  new on every spawn, written to no file (it is on the process's command
  line, which only this Mac's own processes can read), and calls it there:
  a capability URL in place of the key the binary lacks. Left open, and
  bounded: the static files of `--public` (a folder relative to the
  server's working directory, absent in practice) are served outside the
  path; and if the path ever leaked, the risk stays local to this Mac — the
  process binds `127.0.0.1` only, keeps no speech (a recording is posted,
  transcribed in memory and answered), and a page could at most burn the
  GPU with its own audio or make the transcriber load another file as its
  model until the next spawn.
