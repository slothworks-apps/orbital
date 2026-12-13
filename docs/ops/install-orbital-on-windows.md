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
  - the-windows-update-feed-is-signed-with-our-own-key
  - set-up-the-windows-update-feed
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
- WSL 2, with an Ubuntu distribution (22.04 or later) where Claude Code is
  installed. It does not have to be the default. Orbital picks the
  distribution by what it finds there, and asks when that does not decide
  (Which distribution, below); Settings → About names the one in use.
  `wsl --list --verbose` lists the distributions and their WSL versions.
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
into WSL: the installer carries the `orbital` package, and the app hands it
to the distribution over a pipe and installs it as root with
`wsl.exe -u root`. No password is asked, and the distribution does not need
Windows drives mounted. It does this
whenever the app's version and the server's (`/usr/lib/orbital/VERSION`
in WSL) differ, so the two are always the same version.

The server is not a systemd service here. The app starts it when it opens
and it stops when the app quits. `orbital setup` is not needed.

## Starting, and when it does not start

From the first moment Orbital shows a small launch window. While it starts,
the line names the step — Starting WSL, Installing Orbital's server,
Starting the server — and Quit stops it. When it cannot go on, the window
shows one sentence and, where there is one, one action:

| Orbital shows | do |
|---|---|
| WSL is not installed | run the copied `wsl --install` in PowerShell, restart Windows, start Orbital |
| Orbital needs an Ubuntu distribution | run the copied `wsl --install -d Ubuntu`, finish the Ubuntu setup |
| Orbital needs WSL 2 | run the copied `wsl --set-version <name> 2` |
| Which Linux distribution should Orbital run in? | pick one; each says whether Claude Code is installed there. The pick is remembered |
| the last lines `dpkg` printed | the server package failed to install; read them, fix the cause, Try again — or Use another distribution |
| the server's last output | the server did not answer in time; read it, Try again (see Troubleshooting) — or Use another distribution |
| the map says Claude Code is missing | install `claude` inside WSL (Requirements) |

### Which distribution

Distributions that other tools create for themselves — `docker-desktop`,
`rancher-desktop`, `podman-machine` — are never used, even as the default,
and neither is one on WSL 1 or one without `dpkg`. If no other is left,
Orbital asks for Ubuntu. Among the rest it uses, in this order: the one it
used before (and then it starts no other distribution at all); the only
one where Claude Code is installed for the default user; the only one
where Orbital's server is already installed; the WSL default; the only one
left. Otherwise it asks, and a distribution that did not answer in time is
shown as such. Whatever it uses is remembered. A distribution whose
default user is root can be used, but the server and every session then
run as root; the chooser says so.

To move Orbital to another distribution, use **Choose Linux
distribution…** in the tray menu (shown when there is more than one). It
asks first if sessions are working, stops the server and shows the
chooser. **Use another distribution** on a failed start does the same.

Quit and Try again stop the server inside WSL and wait until its port is
free, so a retry starts clean.

## Files and folders

Sessions live in WSL, so every path Orbital shows is a Linux path.

- **Keep repositories inside WSL**, under your Linux home directory
  (`~/…`). Windows drives are reachable as `/mnt/c/…` and work, but git,
  installs and file watching are much slower there.
- **Choosing a folder** (Browse…) opens the Windows folder dialog, at your
  Windows home when the field is empty. Orbital fills in the folder as WSL
  sees it (`C:\Users\you\Projects` becomes `/mnt/c/Users/you/Projects`).
  A folder WSL cannot reach — a network share, another distribution — is
  refused with a sentence saying so.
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

The app checks for updates itself. Every release reaches Windows; Settings
says so under Experimental updates. After it restarts on the new version it
installs the server it carries into WSL (Install, above), so the first
launch after an update takes a little longer.

The installer is unsigned, but the update feed is not: the app checks that
the feed was signed with Orbital's key and refuses an update that was not
([[the-windows-update-feed-is-signed-with-our-own-key]]). Setting the key up
is the maintainer's: [[set-up-the-windows-update-feed]].

## Uninstall

1. Remove Orbital in Settings → Apps.
2. Remove the server inside WSL: `sudo apt remove orbital`.
3. Orbital's data (the database, the token, the device keys) stays in WSL
   under `~/.local/share/orbital` (or `$XDG_DATA_HOME/orbital`). Delete it
   to start over. If the machine is in a device group, remove it from the
   group first.

## Troubleshooting

- **The server does not answer in time.** The window reaches the server on
  `http://127.0.0.1:4737` (never `localhost`, which Windows resolves to the
  IPv6 `::1` first), through WSL's port forwarding. If
  `%UserProfile%\.wslconfig` turns forwarding off (`localhostForwarding=false`)
  or sets a networking mode that does not forward to Windows, the server
  runs but the window cannot reach it. Remove the line, run `wsl --shutdown`,
  start Orbital again. Check from PowerShell with
  `curl.exe -I http://127.0.0.1:4737` while Orbital is starting.
- **WSL was shut down** (`wsl --shutdown`, a Windows update, sleep). The
  server stops with it. Quit Orbital and start it again.
- **Port 4737 is taken**, in WSL or on Windows. Find what holds it: inside
  WSL `ss -ltnp | grep 4737`, on Windows `netstat -ano | findstr 4737`.
- **Antivirus blocks or deletes the installer.** It is unsigned, which some
  antivirus products treat as suspicious. Allow the file, or download it
  again and check its source.
- **The server package does not install.** Inside WSL, run
  `sudo dpkg -i` on the package by hand to see the full error, and check
  `cat /usr/lib/orbital/VERSION`. If the error names a distribution you did
  not mean Orbital to use, choose **Use another distribution**.
- **Orbital runs in the wrong distribution.** Its log line names the one it
  chose and why. Use **Choose Linux distribution…** in the tray menu, or
  quit and delete `wsl-distribution.json` in `%AppData%\@orbital\desktop`
  (the app's data folder).
- **A file on a Windows drive is refused, or Browse… says WSL can't reach
  it,** in a distribution with automount off (`[automount] enabled=false`
  in `/etc/wsl.conf`): it has no Linux path for Windows drives. A custom
  `[automount] root` is read from the distribution and works. Files inside
  the distribution's own folders are not affected.

## What to check by hand

Nothing here has been run on Windows. Before the preview label comes off,
the maintainer checks on a real Windows 10 and Windows 11 machine:

- The installer, and SmartScreen's More info → Run anyway.
- The launch window from the first moment, its steps, and Quit during
  each step.
- Each launch state in the table above, starting from no WSL, from WSL
  without a distribution, with only `docker-desktop`, and from a WSL 1
  distribution.
- With several distributions: the one with Claude Code is chosen whatever
  the list order; with two equal ones the chooser asks and remembers; Use
  another distribution brings the chooser back; a distribution with Windows
  drives not mounted still installs the server.
- The first launch installs the server into WSL without a password; a
  second launch of the same version does not install it again.
- The window loads on `127.0.0.1` with default WSL settings, and with
  `networkingMode=mirrored` in `.wslconfig`.
- Quitting Orbital, and Try again, end the server inside WSL
  (`pgrep -f orbital` returns nothing) and free the port.
- A second launch shows the first window; closing the window hides it and
  the tray brings it back.
- Show in Explorer for a folder under `/mnt/c` and one under `~`; dropping
  a file from Explorer, from `C:` and from `\\wsl.localhost\…`.
- Shortcuts in Alt mode and Ctrl mode, AltGr on a Czech layout, Alt+numpad,
  a terminal in both modes.
- Notifications, and the link to `ms-settings:notifications`.
- An update from one released version to the next, unsigned, and the
  server updated after it; an update whose `latest.yml.sig` is missing or
  wrong is refused.
- The phone pairs with the Windows machine and shows it as Windows.
