---
id: set-up-the-windows-update-feed
title: Set up the Windows update feed and its signing key
type: runbook
status: draft
domain: desktop
related:
  - the-windows-update-feed-is-signed-with-our-own-key
  - 2026-12-12-windows-and-linux-desktop-design
  - install-orbital-on-windows
  - run-orbital-on-an-ubuntu-server
tags:
  - windows
  - release
  - updates
---
# Set up the Windows update feed and its signing key

Once, by the maintainer, before the first Windows release. The Windows app
updates itself from `https://apt.slothworks.io/win/`, and refuses any
`latest.yml` that is not signed with Orbital's own key
([[the-windows-update-feed-is-signed-with-our-own-key]]).

## What the release does

- The `win` job builds the installer, with the `orbital` `.deb` inside,
  while the Mac app builds. `win-publish` uploads only after the Mac's
  GitHub Release is published.
- The `win-publish` job signs `latest.yml` with `WIN_UPDATE_SIGNING_KEY`,
  writes `latest.yml.sig`, and uploads the installer, its blockmap,
  `latest.yml` and `latest.yml.sig` under `win/` in the bucket.
- `win-publish` is the only job that holds both the bucket's key and the
  signing key.

Until the steps below are done, the Windows jobs fail. The `mac` and `deb`
jobs do not wait for them: the Mac app and the apt packages still ship.

## The bucket

The feed is the prefix `win/` in the bucket the apt repository uses
([[run-orbital-on-an-ubuntu-server]] → Once, by the maintainer). Check that
both reach it:

- the bucket's public read covers `win/` (`mc anonymous set download` on the
  whole bucket does);
- the `apt.slothworks.io` route serves it:
  `curl -I https://apt.slothworks.io/win/latest.yml` after the first
  release.

## The signing key

1. **Generate the pair**, in the repository root:
   ```sh
   openssl genpkey -algorithm ed25519 -out update-key.pem
   openssl pkey -in update-key.pem -pubout -out desktop/build/update-key.pub
   ```
2. **Commit the public key**, `desktop/build/update-key.pub`. A build
   without it never checks for updates.
3. **Store the private key** as the repository secret:
   ```sh
   gh secret set WIN_UPDATE_SIGNING_KEY < update-key.pem
   ```
4. **Remove the local private key**, or move it somewhere offline. Do not
   commit it; gitleaks would refuse it anyway.

## Rotating the key

Installed apps trust only the public key they carry. To change keys:

1. Generate a new pair; commit the new public key.
2. Ship one release whose `latest.yml` is still signed with the **old**
   private key. It carries the new public key.
3. Only then replace `WIN_UPDATE_SIGNING_KEY` with the new private key.

An install that skips the release from step 2 cannot verify anything signed
with the new key and stays on its version until it is reinstalled by hand.
If the old private key is lost, that is every install.
