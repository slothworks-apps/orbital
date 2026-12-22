---
id: 2026-12-12-windows-and-linux-desktop-design
title: Orbital's window on Windows and on Linux
type: spec
status: active
domain: desktop
related:
  - off-the-mac-the-window-runs-the-packaged-linux-server
  - alt-stands-in-for-cmd-off-the-mac
  - 2026-10-19-headless-server-design
  - 2026-09-16-electron-wrapper-design
  - cmd-is-orbitals-modifier-and-digits-bind-by-position
  - the-desktop-app-updates-itself
  - the-windows-update-feed-is-signed-with-our-own-key
tags:
  - desktop
  - windows
  - linux
  - shortcuts
---

# Orbital's window on Windows and on Linux

The desktop app has been a Mac app. This adds the same window, with the same
UI, on Windows and on Linux. The server is not ported to Windows: on Windows
it runs inside WSL, where it is the Linux server that already exists.

Decisions and what they ruled out:
[[off-the-mac-the-window-runs-the-packaged-linux-server]],
[[alt-stands-in-for-cmd-off-the-mac]],
[[the-windows-update-feed-is-signed-with-our-own-key]].

## Scope

- **For:** someone who runs Claude Code on a Windows PC (inside WSL) or on a
  Linux desktop, and wants what a Mac user has: the map, the sessions, the
  files of that machine.
- **Lives:** a new download beside the Mac one, marked Preview. Nothing is
  promised until it has run on real machines; none of it could be run on
  Windows or on a Linux desktop while it was built.
- **An existing user notices:** on a Mac, nothing. On an Ubuntu server, the
  `orbital` package grows by the web app and serves it on `127.0.0.1`, which
  nobody reaches unless they open it.
- **Can be set:** the shortcut modifier, Alt or Ctrl, off the Mac only.

## Non-goals

- A native Windows server. Sessions run in WSL: Claude runs Linux commands,
  and `claude` is installed and logged in inside WSL.
- A signed Windows installer. SmartScreen warns on the first run.
- Arm64, and distributions other than Ubuntu LTS (in WSL too).
- A designed title bar off the Mac. The windows use the system's frame until
  a design exists (Design, below).
- In-app updates on Linux. The packages come from the apt repository and
  update with the system's own updates.
- A stable channel on Windows. Every release reaches Windows; see Updates.

## The shape

Three server hosts, one shell. `desktop/src/lib/serverHost.ts` names them and
decides which one a platform gets; `main.ts` stays decision-free.

| platform | host | how the server starts | native modules in the app |
|---|---|---|---|
| macOS | `bundled` | `utilityProcess.fork` of the bundled server, as today | yes, as today |
| Linux | `package` | spawns `/usr/lib/orbital/node /usr/lib/orbital/server/index.mjs` | none |
| Windows | `wsl` | spawns `wsl.exe … /usr/lib/orbital/node /usr/lib/orbital/server/index.mjs` | none |

Off the Mac the shell carries no server and no native module. It runs the
server the `orbital` Linux package installs. So there is one Linux server
build, and the Windows and Linux shells differ only in how they reach it.

### The `orbital` package (server)

- Gains `/usr/lib/orbital/web` (the built web app).
- `orbital.service` sets `ORBITAL_STATIC_DIR=/usr/lib/orbital/web`. A headless
  server therefore serves the UI on `127.0.0.1:<port>`; it stays kind
  `headless` and prints no token link. Reaching it from another machine is
  the user's own SSH tunnel, as the headless ADR already allowed.
- Nothing else about the headless install changes.

### Environment the shell passes to a server it starts

| variable | value |
|---|---|
| `ORBITAL_STATIC_DIR` | `/usr/lib/orbital/web` |
| `ORBITAL_MIGRATIONS_DIR` | `/usr/lib/orbital/server/drizzle` |
| `ORBITAL_RESOLVE_PATH` | `1` |
| `ORBITAL_VERSION` | the app's version |
| `ORBITAL_PARENT_PID` | a pid in the server's own pid namespace (below) |
| `ORBITAL_HOST_OS` | `windows`, under WSL only |
| `ORBITAL_PORT` | passed through when set |

`ORBITAL_HEADLESS` is not set, so the member is kind `desktop`.

Server changes this needs:

- **No token in the log when a desktop shell is the parent.** Today a
  non-headless server prints the `/api/auth?token=` link. With
  `ORBITAL_PARENT_PID` set it prints only the listening line: the shell reads
  the token itself, and on Windows the server's output crosses into another
  system.
- **`ORBITAL_HOST_OS`** overrides the OS name the member reports
  (`shared/src/remote/device.ts` `osName`), so a server in WSL shows as
  Windows to the rest of the group. Only the values `osName` can already
  return are accepted. The OS version stays what WSL reports.
- **The parent watch under WSL.** The server stops itself when
  `ORBITAL_PARENT_PID` is gone. A Windows pid means nothing inside WSL, so the
  shell starts the server through `sh -c 'ORBITAL_PARENT_PID=$PPID exec …'`:
  the parent is then the WSL process that lives exactly as long as that
  `wsl.exe` call.

### Linux: the `orbital-desktop` package

- An electron-builder `.deb`, x64, `Depends: orbital (= <version>)`, published
  to the same apt repository and suites as `orbital`. The versions cannot
  drift apart: apt installs and upgrades them together.
- The shell reads the token from the data dir, as on the Mac
  (`shared/src/dataDir.ts` already has the XDG branch).
- **A server already on the port** is handled by the existing rule
  (`decideAttach`): a headless service the user runs is attached to, not
  stopped, and since it now serves the web app the window works against it.
- The package's server may be missing (someone removed `orbital` by force):
  the shell says so and names `sudo apt install orbital`.

### Windows: the shell and WSL

All WSL knowledge lives in `desktop/src/lib/wsl.ts` as pure functions (the
argv to run, parsing `wsl.exe` output, path translation); `main.ts` only
spawns what they return.

**The server ships inside the installer.** The NSIS installer carries
`orbital_<version>_amd64.deb` as a resource. At launch the shell compares the
app version with `/usr/lib/orbital/VERSION` in WSL and, when they differ or
the file is missing, installs the carried package as root. The `.deb` goes
into the distribution over the call's stdin — `wsl.exe -d <distro> -u root
--exec sh -c '…'` writes it to a `mktemp` file, checks that it arrived whole
(its size), runs `dpkg -i` on it and removes it. No password is needed
(`wsl.exe -u root`), no apt repository is involved, and the server is always
exactly the shell's version. This is how the server updates too: the shell
updates itself, then installs the server it carries.

No Windows path crosses into WSL for this: the install does not depend on
Windows drives being mounted in the distribution, on where they are mounted,
or on the app being installed on a lettered drive.

**Launch states.** The launch window shows from the first moment. Each
state is a plain window with one sentence and, where one exists, one
action. They are decided by `decideWslStart` from what `wsl.exe` answered:

| state | shown | action |
|---|---|---|
| `starting` | the step under way: Starting WSL, Installing Orbital's server, Starting the server | Quit |
| WSL is not installed | Orbital runs its sessions in WSL, which is not installed. | copies `wsl --install` |
| no usable distribution, or the chosen one has no `dpkg` | Orbital needs an Ubuntu distribution. | copies `wsl --install -d Ubuntu` |
| the usable distributions are all WSL 1 | Orbital needs WSL 2. | copies `wsl --set-version <name> 2` |
| the choice of distribution is not clear | Which Linux distribution should Orbital run in? | one button per distribution, with what was found there |
| the server package fails to install | the last lines `dpkg` printed | Try again; Use another distribution, when there is one |
| the server does not answer in time | the server's last output | Try again; Use another distribution, when there is one |
| `claude` is missing in WSL | the designed `missing` state the web app already has | — |

**Which distribution.** A distribution that cannot be Orbital's —
`docker-desktop`, `rancher-desktop`, `podman-machine` — is never a
candidate, nor is one on WSL 1, nor one without `dpkg` (the package could
not go in). Among the rest the shell decides by evidence, never by the
list's order (`wsl --list` puts the default first, so the order moves with
it):

1. the one used before, while it is still listed (kept in
   `wsl-distribution.json` in the app's data). Only it is probed at launch;
   the others are not started at all. If it is now on WSL 1, the launch
   says so rather than moving to another distribution;
2. the only one where `claude` resolves for the default user, looked for as
   the server will: the login shell's `command -v claude`, its failure
   tolerated, then the server's fallback directories (`~/.local/bin` and the
   rest);
3. the only one with Orbital's server already installed;
4. the WSL default;
5. the only candidate;
6. otherwise the launch window asks.

Whatever is used, chosen or picked by evidence, is remembered. Without a
remembered one every candidate is probed once, in parallel, with a timeout
a cold boot survives, under plain `sh` (no profile is read except the
login shell asked about `claude`). A probe that does not answer is tried
once more; one that still does not stops the evidence: the chooser shows
it as "did not answer". The probe also reports the default user's home
and where Windows drives are mounted, read from `/proc/mounts` (a drive's
mount point, so a custom `[automount] root` translates and a distribution
with drives off reads as having none). The case this guards against: a
second distribution, set up for something else with Windows drives not
mounted and no Claude Code, listed ahead of the user's own. The choice and
its reason are logged in one line. That one distribution is then used for
everything: the install, the server, the token, path translation and the
`wslDistro` the web app sees, which Settings → About names. A distribution
whose default user is root is not ruled out; the server and its sessions
then run as root there, and the chooser says so.

The tray's **Choose Linux distribution…** (Windows, with more than one
candidate) moves Orbital: it asks first when sessions are working, stops
the server, forgets the choice and shows the chooser. Every WSL 2
distribution shares one network but has its own pid namespace, so a
server is stopped by its pid in the distribution it was started in (kept
in `wsl-server-distribution.json`), never in the one chosen now; a server
on the port Orbital cannot place is not signalled anywhere, and the launch
says it would not stop.

Quit, and Try again, also stop the server inside WSL by its pid and wait for
the port to be free, so a retry never meets the previous server.

**Reaching the server.** WSL 2 forwards the server's port to Windows. The
shell probes and loads `http://127.0.0.1:<port>`, as on every platform, never
`localhost`: on Windows `localhost` resolves to `::1` first, while the server
in WSL binds IPv4 only, so another local process could listen on
`[::1]:<port>` and be handed the token. This is the first Windows version, so
no older Windows build that does not forward `127.0.0.1` has to be carried
([[off-the-mac-the-window-runs-the-packaged-linux-server]]).

**The token** is read with `wsl.exe -- sh -c 'cat "${XDG_DATA_HOME:-$HOME/.local/share}/orbital/api-token"'`.

**One Orbital at a time.** Off the Mac the shell takes Electron's
single-instance lock; a second launch shows the first one's window. The
"another Orbital's server" check on the Mac compares pids, which cannot be
done across WSL. With the lock, a desktop-owned server found at launch is
always an orphan, and it is stopped (`wsl.exe -- kill <pid>` on Windows).

**Stopping.** Quit ends the `wsl.exe` child and stops the server inside WSL
by its pid. The parent watch above ends the server if neither did.

### Files and folders on Windows

Sessions live in WSL, so every path the server knows is a Linux path.

- Windows drives are `/mnt/c/…` there. They work, and are slower than a
  repository inside WSL (git, installs, file watching). The runbook says so.
- **Choosing a folder** uses the system's folder dialog, as on the Mac, with
  the paths translated in main (`desktop/src/lib/chooseDirectory.ts`). It
  opens at the field's folder in its Windows form, or at the Windows home
  when the field is empty or names nothing, since that is where a Windows
  user's projects are. The folder chosen comes back as its Linux path. One
  WSL cannot reach — a network share, another distribution, a drive when
  the distribution does not mount drives (the probe reads `/proc/mounts`
  for a Windows drive, or failing that anything mounted at `/mnt/c`) — is refused with a sentence and never reaches
  the field as a Windows path. The bridge keeps `chooseDirectory` answering
  a path or null, and adds `chooseDirectoryResult`, which says chosen,
  cancelled or unreachable. Profiles → Browse… uses the same picker. The web
  app's own chooser stays for another device's folders.
- **Show in folder** translates the Linux path for Explorer:
  `/mnt/c/a/b` → `C:\a\b`, anything else → `\\wsl.localhost\<distro>\…`.
- **A dropped or pasted file** arrives as a Windows path and is translated
  the other way; `\\wsl.localhost\<distro>\…` and `\\wsl$\<distro>\…` map back
  to the Linux path. A path that is neither (a network share) is refused with
  a sentence saying why.
- Both translations are pure functions in `wsl.ts` with tests: drive letters
  in either case, spaces, a trailing separator, a distribution name with a
  dash, paths that are not translatable.

## What the shell does differently off the Mac

`desktop/src/lib/platform.ts` holds every per-platform answer as data
(`platformTraits(platform)`), so `main.ts` never branches on
`process.platform` itself.

| | macOS | Windows and Linux |
|---|---|---|
| window frame | hidden inset title bar, traffic lights | the system's frame |
| menu bar | the system's | hidden (`setMenuBarVisibility(false)`, not auto-hide: Alt must not open it); accelerators still work |
| app menu roles | `appMenu`, `services`, `hide`, `front`, `zoom` | left out |
| closing the main window | hides; the tray and the Dock bring it back | hides; the tray and a second launch bring it back; Quit is in the tray. On a GNOME without the AppIndicator extension no tray icon shows, and a second launch is the only way back (decided knowingly) |
| tray icon | template image | a coloured PNG (`.ico` on Windows) |
| frame remembered on | `moved`, `resized` | `move`, `resize`, debounced (Linux has no `moved`) |
| single instance | no | yes |
| notifications | permission probe, System Settings link | no probe, reported as granted; `setAppUserModelId` on Windows; the Windows link is `ms-settings:notifications`, Linux has none |
| update source | GitHub release, Squirrel.Mac | Windows: NSIS from the update feed; Linux: none |
| "Show in Finder" | Finder | "Show in Explorer" / "Show in Files" |

Icons: `build/icon.ico` and `build/icon.png` are generated from the same
artwork as `icon.icns`, and the tray's coloured PNG from `tray.svg`.

### What the web app learns

The preload exposes two values on `window.orbitalDesktop`; they are absent in
a browser.

```ts
platform: 'darwin' | 'win32' | 'linux'
serverHost: 'bundled' | 'package' | 'wsl'
wslDistro?: string                               // under `wsl` only
setShortcutModifier(mode: 'alt' | 'ctrl'): void  // off the Mac only
```

A bridge without `platform` is an older Mac shell.

- `hasWindowBand` is true only on `darwin`: no drag band, no room left for
  traffic lights elsewhere. The window-button calls become no-ops off the Mac.
- Labels that name the Mac or Finder read from the platform: "Show in
  Finder", the "THIS MAC ONLY" settings scope, the update wording.
- The keymap takes its platform from the bridge, then from the browser.

## Shortcuts off the Mac

[[alt-stands-in-for-cmd-off-the-mac]] holds the reasoning.

A setting, **Shortcut modifier**, in Settings → Shortcuts: `Alt` (default) or
`Ctrl`. Key `shortcut_modifier`, per device. It is shown only off the Mac,
and does nothing on one.

The keymap keeps declaring chords once, in the Mac's terms. Off the Mac, one
function maps a key event's modifiers to those terms:

| chord says | means | Alt mode | Ctrl mode |
|---|---|---|---|
| `meta` | Orbital's modifier | Alt | Ctrl |
| `alt` | open this somewhere else | Ctrl | Alt |
| `ctrl` | (`ctrl+Tab`) | Ctrl | Ctrl |
| `shift` | | Shift | Shift |

So ⌘K is Alt+K, ⌘⏎ is Alt+Enter, and ⌥⏎ / ⌥-click are Ctrl+Enter /
Ctrl-click in Alt mode. `ctrl+Tab` never collides: no `alt+Tab` chord exists.

Rules:

- **AltGr is not Alt.** An event with AltGraph (or Ctrl+Alt together) matches
  no chord: on a Czech layout AltGr types `@ [ ] { }`.
- **Alt mode, numpad digits do not bind** on Windows, where Alt+numpad types a
  character code. The digit row binds by position as before.
- **Editing keys stay the system's.** Ctrl+C, X, V, A, Z work in both modes;
  the text fields do that themselves. In Alt mode Alt+C, X, V, A, Z work too,
  through the Edit menu's accelerators, so the hand that knows ⌘C finds it.
- **The terminal, Alt mode:** as on the Mac. A key with the modifier goes to
  Orbital, everything else to the shell, so Ctrl+C stays an interrupt. A
  shell's own Alt+letter bindings are not reachable.
- **The terminal, Ctrl mode:** the shell keeps every Ctrl+key. While a
  terminal has focus only its tab chords work, on Ctrl+Shift (T, W, 1–9), and
  copy and paste on Ctrl+Shift+C / V. This is why Alt is the default.
- **Labels** off the Mac are words joined by `+` (`Alt+K`, `Ctrl+Enter`,
  `Shift+Tab`), not glyphs. Every hint goes through the keymap's formatter;
  the hard-coded `⌘…` strings are replaced. Off the Mac the composer's hint
  drops "paste image" and never wraps, so the longer words take no extra
  line.
- **Call sites that read `metaKey` themselves** use two helpers from the
  keymap, `primaryHeld(e)` and `elsewhereHeld(e)`.
- **The menu and the terminal keys in the main process** follow the mode: the
  renderer reports it through the bridge (`setShortcutModifier`) and re-sends
  the menu commands, whose accelerators the keymap builds; `terminalKeys.ts`
  takes the mode as an argument.
- Changing the setting applies at once, without a restart.

## Updates

- **macOS:** unchanged.
- **Windows:** `electron-updater` with the `generic` provider. The feed is
  `https://apt.slothworks.io/win/` (`latest.yml`, the installer, its
  blockmap), a prefix in the bucket the apt repository already uses. The
  GitHub release is not used: it cannot take files once it is published, and
  the Windows build needs the `.deb`, which is built after that. Every
  release goes to this one feed; a stable channel is
  [[a-stable-channel-on-windows]]; Settings shows a line under Experimental
  updates that this PC gets every release. After the shell restarts on the
  new version it installs the server it carries (above).
- **The feed is signed** ([[the-windows-update-feed-is-signed-with-our-own-key]]).
  The release signs `latest.yml` with an ed25519 key and publishes
  `latest.yml.sig` beside it: base64 of the raw signature over the file's
  bytes. The app carries the public key (`desktop/build/update-key.pub`, PEM
  SPKI), verifies the signature itself, and requires the verified file to
  name the same version and sha512 that the updater is about to download;
  otherwise it refuses the update. A build without a key never checks for
  updates. The installer itself stays unsigned; updating it without
  electron-updater's own signature check is the first thing to verify on a
  real pair of versions.
- **Linux:** the shell never checks. `apt upgrade`, or the system's updater,
  takes both packages.

## Release

Added to `release.yml`, leaving the `mac` job as it is:

- **`deb`** also builds the web app into the `orbital` package, and builds
  `orbital-desktop` with electron-builder. Both are uploaded as artifacts.
- **`deb-publish`** adds both packages to the suite.
- **`win`** (`windows-latest`, after `deb`): takes the `orbital` `.deb`
  artifact, builds the NSIS installer with it inside, and hands the installer,
  its blockmap and `latest.yml` to **`win-publish`**, which signs
  `latest.yml` with `WIN_UPDATE_SIGNING_KEY` (an ed25519 key, PEM PKCS#8)
  and uploads all four, with `latest.yml.sig`, under `win/`. `win-publish`
  is the only job that holds the bucket's key and the signing key. Without
  the signing key the Windows jobs fail and the `mac` and `deb` jobs do not
  wait for them (`docs/ops/set-up-the-windows-update-feed.md`).
- `release-plan.mjs` gains `win`: shipped when the feed's `latest.yml` names
  the version.
- **Order** (changed 2026-12-12, after the first release): the builds start
  together — `mac`, `deb`, `deb-desktop`, and `win` once `deb` has the
  `.deb` — from one commit, the run's own while the Mac ships in it and the
  Release's tag once it has. Only `deb-publish` and `win-publish` wait for
  the Mac's Release to be published; when `mac` fails, nothing is
  published and the packages built in that run are dropped.
- CI (`ci.yml`) runs the desktop's tests on `windows-latest` and
  `ubuntu-latest` too: the path and argv functions must pass on the system
  they are for.

The Windows and Linux builds carry the desktop's version and their lines go
in `desktop/CHANGELOG.md`.

## Phone

Nothing is built for the phone and no route changes. A Windows or Linux
desktop is a member of kind `desktop` like a Mac, so the phone pairs with it
and drives it the same way; under WSL it shows as Windows through
`ORBITAL_HOST_OS`. An older phone needs nothing new: the kind and the OS
names already exist.

The phone is unaffected by construction: its screens keep the wording and
glyphs they had, because the platform module answers for the phone
separately from the desktop's window.

## Design

No canvas exists for the window off the Mac. This change uses the system
frame and hides the menu bar, which takes nothing from the canvas. A designed
title bar is a prompt for Claude Design in the PR, with these constraints:
the window controls are on the right on Windows and vary on Linux; the drag
band must not take transcript height; the tray icon needs a coloured form.

## Testing

Worth testing here, all pure:

- `wsl.ts`: path translation both ways, the argv for each call, parsing
  `wsl.exe --list --verbose` (it prints UTF-16), `decideWslStart`.
- `serverHost.ts` / `platform.ts`: which host and traits a platform gets.
- The keymap: the modifier table above in both modes, AltGr, numpad digits,
  labels, accelerators; the Mac's behaviour unchanged.
- `terminalKeys.ts` in both modes.
- Server: no token link with a desktop parent; `ORBITAL_HOST_OS`.
- `build-deb.mjs`: the web app is in the package.
- The update feed's signature: a good signature passes; a bad one, one by
  another key, or a verified file naming another version or sha512 is
  refused.

Checked by hand, on real machines, by the maintainer — none of it could be
run while building: the installer and SmartScreen, the WSL launch states,
the tray on Windows and on GNOME, notifications, an update from one version
to the next, the apt install of both packages.
