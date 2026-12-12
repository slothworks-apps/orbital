---
id: install-orbital-on-windows
title: Install Orbital on Windows
type: runbook
status: draft
domain: desktop
related:
  - 2026-12-12-windows-and-linux-desktop-design
  - off-the-mac-the-window-runs-the-packaged-linux-server
  - alt-stands-in-for-cmd-off-the-mac
  - run-orbital-on-an-ubuntu-server
  - a-stable-channel-on-windows
tags:
  - desktop
  - windows
  - wsl
---
# Install Orbital on Windows

## What it is

Orbital's window on Windows. The window is a Windows app; the server and
every session run inside WSL (Windows Subsystem for Linux), where Claude
Code runs Linux commands on Linux paths. The server is the same one the
`orbital` package runs on an Ubuntu server
([[run-orbital-on-an-ubuntu-server]]). Spec:
[[2026-12-12-windows-and-linux-desktop-design]].

- **Preview:** none of it was run on Windows while it was built. Expect
  rough edges until it has run on real machines.
- **Unsigned:** Windows warns before the first run (Install, below).
- **One update feed:** every release reaches Windows; there is no stable
  channel here yet ([[a-stable-channel-on-windows]]).

## Requirements

- Windows 10 or 11, x64.
- WSL 2, with Ubuntu 22.04 or 24.04 as the **default distribution**.
  Orbital uses the default one and names it in Settings → About.
  `wsl --list --verbose` shows which one is the default (marked `*`) and
  its WSL version.
- Claude Code installed and logged in **inside WSL**, not on Windows. Open
  the Ubuntu terminal, install it with its native installer and run
  `claude` once to log in. The native installer puts `claude` in
  `~/.local/bin`, where the server finds it. A `claude` installed with npm
  under nvm is not found: the server starts without an interactive shell,
  and Ubuntu's `~/.bashrc` stops before it loads nvm.

To install WSL with Ubuntu, in PowerShell: `wsl --install -d Ubuntu`, then
restart Windows and finish the Ubuntu setup it opens.

## Install

1. Download the installer. It is not on the GitHub release: it is
   published to the update feed `https://apt.slothworks.io/win/`, where
   `latest.yml` names the current file.
2. Run it. SmartScreen says "Windows protected your PC", because the
   installer is not signed. Click **More info**, then **Run anyway**.
3. Start Orbital.

On the first launch, and after every update, Orbital installs its server
into WSL: the installer carries the `orbital` package, and the app installs
it as root with `wsl.exe -u root`. No password is asked. It does this
whenever the app's version and the server's (`/usr/lib/orbital/VERSION`
in WSL) differ, so the two are always the same version.

The server is not a systemd service here. The app starts it when it opens
and it stops when the app quits. `orbital setup` is not needed.

## When it does not start

Each of these shows a plain window with one sentence and, where there is
one, one action.

| Orbital shows | do |
|---|---|
| WSL is not installed | run the copied `wsl --install` in PowerShell, restart Windows, start Orbital |
| WSL has no Linux distribution | run the copied `wsl --install -d Ubuntu`, finish the Ubuntu setup |
| Orbital needs WSL 2 | run the copied `wsl --set-version <name> 2` |
| the last lines `dpkg` printed | the server package failed to install; read them, fix the cause, Try again |
| the server's last output | the server did not answer in time; read it, Try again (see Troubleshooting) |
| the map says Claude Code is missing | install `claude` inside WSL (Requirements) |

## Files and folders

Sessions live in WSL, so every path Orbital shows is a Linux path.

- **Keep repositories inside WSL**, under your Linux home directory
  (`~/…`). Windows drives are reachable as `/mnt/c/…` and work, but git,
  installs and file watching are much slower there.
- **Choosing a folder** uses Orbital's own folder list, not the Windows
  dialog: it lists the folders WSL sees.
- **Show in Explorer** opens a folder under `/mnt/c/a/b` as `C:\a\b`, and
  any other as `\\wsl.localhost\<distro>\…`.
- **Dropping or pasting a file** from Windows works for files on a lettered
  drive and under `\\wsl.localhost\…` or `\\wsl$\…`. A file on a network
  share is refused, with a sentence saying why.

## Shortcuts

Orbital's modifier is **Alt** where the Mac uses ⌘: ⌘K is Alt+K, ⌘⏎ is
Alt+Enter. Where the Mac uses ⌥ ("open this somewhere else"), Windows uses
Ctrl: Ctrl+Enter, Ctrl-click. Labels in the app read `Alt+K`, not glyphs.

- **Settings → Shortcuts → Shortcut modifier** switches to **Ctrl**. Then
  ⌘K is Ctrl+K and ⌥ becomes Alt. In Ctrl mode a focused terminal keeps
  every Ctrl+key for the shell; only its tab chords (Ctrl+Shift+T, W, 1–9)
  and copy and paste (Ctrl+Shift+C, V) reach Orbital.
- **AltGr is not Alt.** It types characters on many layouts (on a Czech
  one, `@ [ ] { }`) and never triggers a shortcut.
- **Alt+numpad digits** type character codes on Windows, so in Alt mode
  only the digit row switches sessions.
- Ctrl+C, X, V, A, Z work in both modes; in Alt mode Alt+C, X, V, A, Z too.
- In Alt mode a terminal's own Alt+letter bindings do not reach the shell.

The ADR [[alt-stands-in-for-cmd-off-the-mac]] has the reasons.

## Updating

The app checks for updates itself. After it restarts on the new version it
installs the server it carries into WSL (Install, above), so the first
launch after an update takes a little longer.

## Uninstall

1. Remove Orbital in Settings → Apps.
2. Remove the server inside WSL: `sudo apt remove orbital`.
3. Orbital's data (the database, the token, the device keys) stays in WSL
   under `~/.local/share/orbital` (or `$XDG_DATA_HOME/orbital`). Delete it
   to start over. If the machine is in a device group, remove it from the
   group first.

## Troubleshooting

- **The server does not answer in time.** The window reaches the server on
  `http://localhost:4737`, through WSL's localhost forwarding. If
  `%UserProfile%\.wslconfig` turns forwarding off (`localhostForwarding=false`)
  or sets a networking mode that does not forward to Windows, the server
  runs but the window cannot reach it. Remove the line, run `wsl --shutdown`,
  start Orbital again.
- **WSL was shut down** (`wsl --shutdown`, a Windows update, sleep). The
  server stops with it. Quit Orbital and start it again.
- **Port 4737 is taken**, in WSL or on Windows. Find what holds it: inside
  WSL `ss -ltnp | grep 4737`, on Windows `netstat -ano | findstr 4737`.
- **Antivirus blocks or deletes the installer.** It is unsigned, which some
  antivirus products treat as suspicious. Allow the file, or download it
  again and check its source.
- **The server package does not install.** Inside WSL, run
  `sudo dpkg -i` on the package by hand to see the full error, and check
  `cat /usr/lib/orbital/VERSION`.

## What to check by hand

Nothing here has been run on Windows. Before the preview label comes off,
the maintainer checks on a real Windows 10 and Windows 11 machine:

- The installer, and SmartScreen's More info → Run anyway.
- Each launch state in the table above, starting from no WSL, from WSL
  without a distribution, and from a WSL 1 distribution.
- The first launch installs the server into WSL without a password; a
  second launch of the same version does not install it again.
- The window loads on `localhost` with default WSL settings, and with
  `networkingMode=mirrored` in `.wslconfig`.
- Quitting Orbital ends the server inside WSL (`pgrep -f orbital` returns
  nothing).
- A second launch shows the first window; closing the window hides it and
  the tray brings it back.
- Show in Explorer for a folder under `/mnt/c` and one under `~`; dropping
  a file from Explorer, from `C:` and from `\\wsl.localhost\…`.
- Shortcuts in Alt mode and Ctrl mode, AltGr on a Czech layout, Alt+numpad,
  a terminal in both modes.
- Notifications, and the link to `ms-settings:notifications`.
- An update from one released version to the next, unsigned, and the
  server updated after it.
- The phone pairs with the Windows machine and shows it as Windows.
