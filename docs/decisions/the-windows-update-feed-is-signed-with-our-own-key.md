---
id: the-windows-update-feed-is-signed-with-our-own-key
title: The Windows update feed is signed with a key of our own
status: in-force
type: adr
domain: desktop
related:
  - off-the-mac-the-window-runs-the-packaged-linux-server
  - 2026-12-12-windows-and-linux-desktop-design
  - the-desktop-app-updates-itself
  - set-up-the-windows-update-feed
tags:
  - desktop
  - windows
  - updates
  - security
---
# The Windows update feed is signed with a key of our own

## Context

The Windows app updates itself with electron-updater from a feed at
`https://apt.slothworks.io/win/`: `latest.yml`, the installer and its
blockmap, in the same bucket as the apt repository. The installer is not
signed ([[off-the-mac-the-window-runs-the-packaged-linux-server]]), so
electron-updater has no publisher signature to check.

Without anything else, whoever can write to the bucket can replace
`latest.yml` and the installer, and every Windows install runs what they
put there at its next update — and, through the server package the app
installs as root, gets root in that machine's WSL. The apt repository in
the same bucket does not have this problem: its index is signed with gpg,
and apt refuses an unsigned or wrongly signed one.

## Decision

- The release signs `latest.yml` with an ed25519 key and publishes
  `latest.yml.sig` beside it: base64 of the raw signature over the file's
  exact bytes.
- The private key is the GitHub secret `WIN_UPDATE_SIGNING_KEY` (PEM
  PKCS#8). Only the `win-publish` job holds it.
- The app carries the public key, `desktop/build/update-key.pub` (PEM
  SPKI). It verifies the signature itself, and requires the verified file
  to name the same version and sha512 that the updater is about to
  download. Anything else is refused.
- A build without the key never checks for updates.

The bucket's key alone is then no longer enough to ship code to Windows
installs; the signing key is needed as well.

## Ruled out

- **Trusting TLS and the bucket.** TLS proves the file came from
  `apt.slothworks.io`, not who wrote it there. Write access to the bucket
  is held by CI and by whoever administers the storage, and would be code
  execution on every Windows install.
- **Turning auto-update off.** Each update would then be a manual download
  of an unsigned installer, which meets SmartScreen again every time, and
  installs would stay on old versions.
- **Code signing the installer.** Still ruled out for its cost (the
  parent ADR). It would not replace this either: electron-updater's
  publisher check needs a signed installer, which this build has not.

## Consequences

- Setting up the key is a one-time step before the first Windows release;
  until then the Windows jobs fail, and the Mac and the `.deb` ship
  regardless ([[set-up-the-windows-update-feed]]).
- Shipped apps trust only the key they carry. Rotating it takes one release
  signed with the old key that carries the new public key; only installs
  that took that release follow the new key.
- Losing the private key without a rotation strands every install on its
  version: it would have to be reinstalled by hand.
