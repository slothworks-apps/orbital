---
id: install-orbital-on-a-linux-desktop
title: Install Orbital on a Linux desktop
type: runbook
status: draft
domain: desktop
related:
  - 2026-12-12-windows-and-linux-desktop-design
  - off-the-mac-the-window-runs-the-packaged-linux-server
  - alt-stands-in-for-cmd-off-the-mac
  - run-orbital-on-an-ubuntu-server
tags:
  - desktop
  - linux
---
# Install Orbital on a Linux desktop

## What it is

Orbital's window on a Linux desktop. Two packages from the same apt
repository:

- `orbital` — the server, the same one an Ubuntu server runs
  ([[run-orbital-on-an-ubuntu-server]]), installed under `/usr/lib/orbital`.
- `orbital-desktop` — the window (an Electron app). It carries no server of
  its own: it starts the one `orbital` installed, and depends on exactly
  its own version of it, so apt installs and upgrades the two together.

Spec: [[2026-12-12-windows-and-linux-desktop-design]].

- **Preview:** none of it was run on a Linux desktop while it was built.
- **Supported:** Ubuntu 22.04 and 24.04 on x64 (amd64).
- **Not bundled:** Claude Code. Install it and log in yourself, with its
  native installer, so `claude` is in `~/.local/bin`. A `claude` installed
  with npm under nvm may not be found, for the reason the server runbook
  gives.

## Install

1. **Add the apt source**, as in [[run-orbital-on-an-ubuntu-server]] →
   Install, step 2: the same key, the same `orbital.sources` file.
2. **Install the window:**
   ```sh
   sudo apt update && sudo apt install orbital-desktop
   ```
   This pulls in `orbital` of the same version.
3. Start Orbital from the application menu.

Do not run `orbital setup`, and no systemd service is needed. The window
starts the server when it opens and stops it when it quits, the way the
Mac app does. `orbital setup` is for a machine with no window, where the
server runs as a service.

The data dir is the same as the server's: `~/.local/share/orbital` (or
`$XDG_DATA_HOME/orbital`).

## When a headless service already runs

If `orbital setup` was run on this machine, its service already listens on
the port. The window attaches to it instead of starting a second server,
and leaves it running when it quits. The service serves the web app too,
so the window works the same against it.

If the `orbital` package was removed by force and the server is missing,
the window says so and names `sudo apt install orbital`.

## The tray, and closing the window

Closing the window does not quit Orbital: it hides the window, as on the
Mac and on Windows, and the server and its sessions keep running. The tray
icon brings the window back, and **Quit is in the tray**. Starting Orbital
again also brings it back: a second launch shows the first window instead
of opening another.

GNOME shows no tray icons without the AppIndicator extension (Ubuntu ships
it as "Ubuntu AppIndicators", on by default). Without it there is no tray
icon at all, and starting Orbital again from the application menu is the
only way back to the window. This was decided knowingly, over quitting
when the window closes
([[off-the-mac-the-window-runs-the-packaged-linux-server]]).

## Shortcuts

Orbital's modifier is **Alt** where the Mac uses ⌘ (⌘K is Alt+K), and Ctrl
where the Mac uses ⌥. **Settings → Shortcuts → Shortcut modifier**
switches to **Ctrl**; in Ctrl mode a focused terminal keeps every Ctrl+key
for the shell. AltGr never triggers a shortcut. The Windows runbook
([[install-orbital-on-windows]] → Shortcuts) has the full list.

Some desktops take Alt+\` or Alt-drag for themselves. Switch to Ctrl mode
if a shortcut never reaches Orbital.

## Updating

The window never checks for updates. `sudo apt upgrade`, or the system's
own updater, takes both packages. Running sessions stop when the server
restarts on the new version; they continue from their transcripts.

## Uninstall

```sh
sudo apt remove orbital-desktop orbital
```

The data dir stays; delete it to start over. If the machine is in a
device group, remove it from the group first. If a headless service was
set up too, follow the server runbook's Uninstall instead.

## What to check by hand

Nothing here has been run on a Linux desktop. Before the preview label
comes off, the maintainer checks on Ubuntu 22.04 and 24.04 desktops:

- `apt install orbital-desktop` from the repository pulls in `orbital` of
  the same version, and `apt upgrade` takes both.
- The window starts the server, and quitting ends it.
- With a headless service set up on the same machine, the window attaches
  to it and leaves it running on quit.
- The tray icon on GNOME with and without the AppIndicator extension; a
  second launch brings the hidden window back; Quit in the tray ends the
  server; how Orbital can be quit when no tray icon shows.
- The window's size and position are remembered across a restart.
- Notifications.
- Shortcuts in Alt and Ctrl mode, AltGr on a Czech layout, a terminal in
  both modes.
- Show in Files, and dropping a file from the file manager.
- `orbital` removed by force (`dpkg -r --force-depends orbital`): the window
  names `sudo apt install orbital`.
