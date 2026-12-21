---
id: run-orbital-on-an-ubuntu-server
title: Run Orbital on an Ubuntu server
type: runbook
status: draft
domain: remote
related:
  - 2026-10-19-headless-server-design
  - a-headless-orbital-is-a-full-member
  - run-the-relay
  - install-orbital-on-a-linux-desktop
  - install-orbital-on-windows
tags:
  - server
  - linux
  - deploy
---
# Run Orbital on an Ubuntu server

## What it is

The `orbital` package runs Orbital's server without a window or a map on
an always-on Ubuntu machine. It runs as a systemd user service under one
account, as a member of kind `headless` of the device group. The Mac and
the phone see and drive its sessions through the relay, so they keep
running while the Mac sleeps. Spec: [[2026-10-19-headless-server-design]].

- **Preview:** the package is new. Expect rough edges until it has run
  on a few servers.
- **Supported:** Ubuntu 22.04 and 24.04 on x64 (amd64).
- **Not bundled:** Claude Code. Install it and log in on the server
  yourself.
- **Files:** sessions work on repositories cloned on the server. Nothing
  syncs files between members.
- **Web app:** since the Windows and Linux desktop release, the service
  also serves Orbital's web app. After updating, the server answers with
  the web app on its port on `127.0.0.1` (4737 unless `ORBITAL_PORT` says
  otherwise), and only there: nobody reaches it unless they open an SSH
  tunnel of their own to that port, and the server still prints no token
  link.

The same package is the server behind Orbital's window on a Linux desktop
([[install-orbital-on-a-linux-desktop]]) and on Windows, inside WSL
([[install-orbital-on-windows]]).

## Once, by the maintainer: the apt repository

The release job publishes to a bucket on the shared MinIO on Dokploy (the
one Beam uses), served at `apt.slothworks.io`.
Before the first release:

1. **Check the package name.** No `orbital` package may exist in Ubuntu's
   archives. Run `apt-cache policy orbital` on a 22.04 and a 24.04 box,
   and search packages.ubuntu.com.
2. **Create the bucket.** Make a bucket on the shared MinIO, say
   `orbital-apt`, and let anyone read it:
   `mc anonymous set download <alias>/orbital-apt`.
3. **Serve it.** In Dokploy, route `apt.slothworks.io` (HTTPS) to MinIO's
   S3 port. Prefix every path with the bucket, so that
   `https://apt.slothworks.io/dists/…` reads `/orbital-apt/dists/…`.
   Check it with
   `curl -I https://apt.slothworks.io/orbital.gpg` after the first release.
4. **Create a key for CI.** Make a MinIO user, or a service account,
   whose policy allows read and write on `orbital-apt` only.
5. **Create the signing key.** It signs this repository only:
   ```sh
   gpg --quick-gen-key "Orbital apt repository <orbital@slothworks.io>" ed25519 sign never
   gpg --armor --export-secret-keys <fingerprint>
   ```
6. **Add the repository secrets:**

   | secret | value |
   |---|---|
   | `APT_GPG_PRIVATE_KEY` | the armored secret key from step 5 |
   | `APT_GPG_PASSPHRASE` | its passphrase, if it has one |
   | `S3_ENDPOINT` | MinIO's S3 API URL, e.g. `https://minio.example` (not the `apt.` domain) |
   | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the key from step 4 |
   | `S3_BUCKET` | `orbital-apt` |

   Without them the `deb-publish` job in `release.yml` stops at its first step and
   names the missing secrets.

What the job does on each new desktop version:
- It builds the `.deb` while the Mac app builds, from the same commit. It
  is not attached to the GitHub Release, because releases are immutable
  once published; the apt repository is where it lives.
- It publishes only after the desktop's GitHub Release is published. When
  the Mac build fails, nothing is published.
- It adds the `.deb` to the repository, keeping every earlier version.
- It signs the repository, uploads it, and checks it through
  `apt.slothworks.io`.
- It publishes the public key as `https://apt.slothworks.io/orbital.gpg`.
- A run that failed is retried on the next push to `main`, because the
  plan checks whether the repository lists the version yet. Once the
  Release is out, the retry builds from the Release's tag, not from the
  newer `main`.

Only the `deb-publish` job holds the signing key and the bucket's key. It runs no npm
and gets the `.deb` from the `deb` job, which builds it from the Mac
app's commit: the run's own while the Mac builds in it, the desktop's tag
once it has shipped.

The signed index carries `Valid-Until`, `APT_VALID_DAYS` ahead.
`apt-resign.yml` signs it again on the first of every month, using the
same secrets.
- **GitHub turns scheduled workflows off** after 60 days with no
  activity in the repository. Check Actions now and then, and turn it
  back on there.
- **After a failure,** start it by hand with Run workflow.
- **If the index expires,** `apt update` on the servers says the Release
  file is expired, and Update fails. Running the workflow fixes it.

## Install

On the server, as the account Orbital should run as (not root).

1. **Install Claude Code** with its native installer, and log in by
   running `claude` once. The native installer puts `claude` in
   `~/.local/bin`, where the service finds it. A `claude` installed with
   npm under nvm is not found: the service starts without an interactive
   shell, and Ubuntu's `~/.bashrc` stops before it loads nvm.
2. **Add the source and install.** The source file must be named
   `orbital.sources`: the updater refreshes only that file, and only that
   file follows the update channel (see Updating).
   ```sh
   sudo install -d -m 0755 /etc/apt/keyrings
   curl -fsSL https://apt.slothworks.io/orbital.gpg | sudo tee /etc/apt/keyrings/orbital.gpg >/dev/null
   printf 'Types: deb\nURIs: https://apt.slothworks.io\nSuites: stable\nComponents: main\nArchitectures: amd64\nSigned-By: /etc/apt/keyrings/orbital.gpg\n' \
     | sudo tee /etc/apt/sources.list.d/orbital.sources >/dev/null
   sudo apt update && sudo apt install orbital
   ```
3. **Set up the service:**
   ```sh
   orbital setup
   ```
   It lists the root steps and runs each with `sudo`:
   - records this user in `/etc/orbital/user`;
   - creates the update request directory `/var/lib/orbital/update`;
   - enables the updater;
   - turns on lingering, so the service starts at boot without a login.

   Then it starts the service and prints `orbital status`. Running it again
   changes nothing. A machine runs Orbital for one user.
4. **Set the relay.** Use the same relay as the rest of the group, and set
   it before pairing:
   ```sh
   orbital relay set wss://relay.example --secret   # prompts for the secret
   ```
   Never pass the secret as an argument. To read it from a file in a
   script, use `--secret-stdin`.
5. **Join the group.**
   - **When a Mac manages the group:** click Add a device on the Mac, then
     run `orbital join` and paste its code. The CLI prints a code; type it
     into the Mac's dialog.
   - **When the server starts the group:** a phone shows its own code; run
     `orbital join` and paste it. The server becomes the primary. Later
     devices are added with `orbital devices add`.

## Every day

| | |
|---|---|
| state | `orbital status`, `orbital devices list` |
| server logs | `journalctl --user -u orbital` |
| restart | `systemctl --user restart orbital` |
| port or data dir | `systemctl --user edit orbital`, then `Environment=ORBITAL_PORT=…` (the CLI reads the unit's port too) |
| rename this server | `orbital devices rename <name>` |
| leave the group | `orbital devices leave` |

The data dir is `~/.local/share/orbital` (or `$XDG_DATA_HOME/orbital`).

Do not set `XDG_DATA_HOME` only in a shell profile. The service does not
read the profile, so the CLI and the server would look for the token in
different places. Set it in both, or in neither.

## Updating

When a newer version is in the repository, Settings → Devices on the Mac
and the phone shows "update available" on the server's row. Update
installs it. Any member may press it, and the phone can too. From the
server itself, run `orbital update`, or `orbital update <name>` to update
another member.

When sessions are running there, the confirm also offers **when sessions
finish**:
- the member waits until none is mid-turn or waiting on a decision;
- `orbital update [<name>] --when-idle` does the same from the server;
- any member cancels the wait, or run `orbital update --cancel [<name>]`.

A restart of the server drops a wait.

How it works:
- The service writes a request file into `/var/lib/orbital/update`.
  `orbital setup` makes that directory owned by the user, mode `0700`.
- The root unit `orbital-update.path` sees it and starts
  `orbital-update.service`.
- That service runs `apt-get update` for `orbital.sources` only, then
  `apt-get install --only-upgrade orbital`.
- The package's `postinst` restarts the user service.
- Running sessions stop. They continue from their transcripts.

The request file's content is ignored, so the request cannot name a
version or a package. The pin in `/etc/apt/preferences.d/orbital.pref`
keeps `orbital` from any other source from winning.

### The update channel

Releases reach the `experimental` suite first, and `stable` only after
they are promoted (ADR `a-release-reaches-experimental-before-stable`).
Which suite the server follows is the group's `update_channel` setting,
shared by every Mac and server of the group. A server without a group has
it to itself.

To turn it on or off:
- on a Mac, Settings → Updates → Experimental updates;
- on the server, `orbital experimental on` or `orbital experimental off`.
  `orbital experimental` shows which it is.

Turning it on asks first, as the Mac's switch does; `--yes` skips the
question. Turning it off asks nothing. Either way it changes the setting
for every device in the group, the phones included.

How the suite switches:
- At start, and whenever `update_channel` changes (on this server or on
  another member), the service writes `/var/lib/orbital/update/channel`:
  `experimental` or `stable`. It writes only when the content differs.
- The root unit `orbital-channel.path` sees the change and starts
  `orbital-channel.service`, which runs `/usr/lib/orbital/update channel`.
- The script reads the file only when it is a regular file, not a
  symlink. Only the exact word `experimental` means experimental;
  anything else, or no file, means stable.
- It rewrites the `Suites:` line of
  `/etc/apt/sources.list.d/orbital.sources`, only when it names the other
  suite, and runs `apt-get update` for that file. It installs nothing.
  Settings → Devices shows the new candidate within a few minutes.
- An update request applies the channel first, then updates as above.
- Without `orbital.sources`, the channel cannot switch. The script logs
  that and leaves the source as it is. Rename the source file to
  `orbital.sources` to fix it.

Turning experimental off downgrades nothing. The pin is below 1000, so
apt stays on the installed version until stable passes it.

`orbital setup` turns `orbital-channel.path` on beside the updater. A
server set up before the channel existed gets it with the upgrade.

To see what the channel did:
```sh
journalctl -u orbital-channel
grep Suites /etc/apt/sources.list.d/orbital.sources
```

`sudo apt upgrade` works as well.

If an update fails, the row says so. Find the reason here:
```sh
journalctl -u orbital-update
```

To downgrade, run `sudo apt install orbital=<version>`. Every released
version stays in the repository.

## Uninstall

```sh
sudo apt purge orbital
sudo loginctl disable-linger "$USER"   # if nothing else needs it
```

Purge removes `/etc/orbital` and `/var/lib/orbital` and the pin. It keeps
the data dir. Remove the device from the group first, on the primary or
with `orbital devices leave`.

## When something is wrong

- **"Orbital is not running":** run `systemctl --user status orbital`
  and look at the journal. After a reboot, check that lingering is on:
  `loginctl show-user "$USER" -p Linger`.
- **The relay refuses the secret:** `orbital status` names the error. Set
  the secret again with `orbital relay secret`.
- **`orbital` run as root or as another user:** it says which user
  Orbital runs as. Run it as that user (`sudo -u <user> orbital …`).
- **Sessions do not notice new transcripts:** a large
  `~/.claude/projects` can use up the inotify watches. Raise the limit:
  `echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-orbital.conf && sudo sysctl --system`.
- **A test build on a Mac:** run `brew install dpkg` (and `gnupg` to sign
  a test repository), then
  `npm run build -w server && node scripts/build-deb.mjs`.
