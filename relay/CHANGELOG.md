# Changelog — Orbital relay

All notable changes to the relay image. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow `version` in `relay/package.json`.

## [Unreleased]

## [0.7.1] — 2026-12-31
### Changed
- Updated dependencies.

## [0.7.0] — 2026-12-21
### Added
- An alert the user armed on a session reaches a sleeping phone with sound, on its own notification channel; every other notification stays silent as before.
### Changed
- Updated dependencies.

## [0.6.4] — 2026-12-03
### Changed
- A notification carries the session's anonymous token where the phone can read it on a tap.

## [0.6.3] — 2026-10-29
### Changed
- Updated dependencies.

## [0.6.2] — 2026-10-27
### Changed
- Updated dependencies.

## [0.6.1] — 2026-10-19
### Fixed
- The notification that wakes a phone says "A session has an update" instead of claiming a session needs your input, since it is also sent when a session only finished its turn, stopped or failed.

## [0.6.0] — 2026-10-17
### Added
- Devices of one Orbital group pair with each other without a code, once both ask for it. Pairing and unpairing within a group has a request limit of its own, so a busy group never locks a device out of connecting.
- A device that connects is told every device it is paired with, not only those online, so a phone can tell when the last of its pairs is gone.
- Every pairing request from a phone gets the answer a web view needs, so a phone can show its own code, confirm a device and link with its group.
### Fixed
- A pairing code used while the device that showed it is offline is no longer used up: it works again once that device is back, until it expires.

## [0.5.0] — 2026-10-15
### Changed
- Notifications sent through the relay replace each other per session instead of piling up: the shade holds at most one per session, and each says "A session needs your input" rather than counting.

## [0.4.0] — 2026-10-08
### Changed
- The relay stores no device names any more: it drops the Mac's and the phones' names and platforms it kept, and passes a phone's name to its Mac sealed, unreadable to the relay.
- Notifications sent through the relay read "Orbital" without the Mac's name, so Firebase and Apple's push service see no name either.
- The Mac and the phone now need this relay: update the relay before them.
### Fixed
- A phone removed from a Mac at the very moment it reconnects is now told it is unpaired, and can no longer reach that Mac through the connection it opened.
- A relay with a shared secret limits how many wrong secrets one address may try on a connection, as it already did for pairing, so the secret cannot be guessed by connecting over and over.

## [0.3.0] — 2026-10-07
### Added
- The relay tells the Mac and the phone which version it runs, so they can say when it needs an update instead of going quiet.

## [0.2.0] — 2026-10-04
### Added
- An optional shared secret (`RELAY_SECRET`): when it is set, the relay accepts only devices and pairing requests that present it, and a device with a missing or wrong secret is told so and stops reconnecting.
- A phone that connects expecting to be paired is told when its pair no longer exists, so it notices a Mac that removed it while it was away.
- The pairing redeem endpoint answers CORS requests, so the Android app can pair from its WebView.
### Changed
- The image runs on Node 24 LTS.
### Fixed
- The Docker image builds without a compiler toolchain.

## [0.1.0] — 2026-10-01
### Added
- First release of the Orbital relay: a blind relay between a Mac running Orbital and its paired phones. It routes end-to-end encrypted frames between the devices of a pair and never sees what they carry.
- Devices sign in with their own keys, and frames are routed only between devices that are paired with each other.
- Signed pairing endpoints for the whole flow: the Mac asks for a pairing code, the phone redeems it with a proof from the QR code that the relay never sees, the Mac confirms, and either side can revoke the pair.
- Presence: each device learns when its paired devices come online or go away.
- A phone that is offline is woken with a push notification through Firebase Cloud Messaging; without Firebase credentials, wakes are only logged.
- Pairing requests are rate-limited per client address, with `RELAY_TRUST_PROXY` for running behind a reverse proxy.
- Storage in SQLite by default, or in Postgres through `RELAY_DATABASE_URL`.
- Logs carry metadata only, never message content.
- Shipped as a Docker image.
