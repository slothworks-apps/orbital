---
id: off-the-mac-the-window-runs-the-packaged-linux-server
title: Off the Mac, the window runs the packaged Linux server; on Windows, inside WSL
status: in-force
type: adr
domain: desktop
related:
  - 2026-12-12-windows-and-linux-desktop-design
  - a-headless-orbital-is-a-full-member
  - desktop-wrapper-electron
  - the-desktop-app-updates-itself
tags:
  - desktop
  - windows
  - linux
---
# Off the Mac, the window runs the packaged Linux server

## Context

The desktop app was built for macOS only. The server assumes a POSIX
system throughout: a login shell run as `<shell> -lc`, signals and process
groups, a pty, paths split on `/`. A Linux build of it already ships as the
`orbital` package for headless servers.

People on Windows mostly run Claude Code inside WSL, where their
transcripts and repositories live.

## Decision

- The server is not ported to Windows. On Windows the Electron shell starts
  the Linux server inside WSL and attaches to it over `localhost`.
- Off the Mac the shell carries no server and no native module. On Linux and
  on Windows alike it runs what the `orbital` package installed under
  `/usr/lib/orbital`. The package gains the built web app.
- On Linux the shell is a second package, `orbital-desktop`, that depends on
  the same version of `orbital`.
- On Windows the installer carries the `orbital` `.deb` and installs it into
  WSL as root whenever the versions differ.
- The Electron shell has one non-Mac variant. Per-platform answers are data
  (`platformTraits`), and the three ways to start a server are one seam
  (`serverHost`).
- The Windows build is not signed.

## Ruled out

- **A native Windows server.** Every POSIX assumption above would need a
  Windows branch, `node-pty` would run on ConPTY, and a server on Windows
  would not see the transcripts of a Claude that runs in WSL. It is also a
  third server to keep working with every later feature.
- **Bundling the server in the Linux shell, as on the Mac.** Two Linux
  server builds (one for the bundled Node, one for Electron's), and a
  headless install and a desktop install on one machine would differ.
- **One Linux package for both.** A headless server would install Electron
  and the GUI libraries it depends on.
- **Installing the server into WSL from the apt repository.** The shell and
  the server could differ in version, the release would have to publish the
  package before the installer, and the first run would need the network.
- **Publishing the Windows installer on the GitHub release.** A published
  release takes no more files, and the installer is built after it: it
  carries the `.deb`, which is built from the release's tag.
- **Code signing for Windows.** A yearly cost and a hardware or cloud key.
  It can be added later without changing anything else.
- **The system's folder dialog under WSL.** It returns Windows paths, and
  cannot be started inside a Linux home directory. The web app's own
  chooser already lists the server's folders.

## Consequences

- Sessions on Windows are Linux sessions. Windows drives are reachable as
  `/mnt/<drive>` and are slower than a repository inside WSL.
- A headless server now serves the web app on `127.0.0.1`. The headless ADR
  ruled out a public port, not this; nobody reaches it without a tunnel of
  their own.
- Three systems to check for every later change to the shell or the keymap.
  The `review-platforms` agent exists for that.
- Nothing off the Mac could be run while it was built. It ships as a
  preview until it has been used on real machines.
- Windows has one update feed, so every release reaches it
  ([[a-stable-channel-on-windows]]).
