---
id: 2026-10-20-update-restart-keeps-sessions-design
title: An update restarts the server only when it changed, and can continue what it cut off
type: spec
status: active
domain: desktop
related:
  - the-desktop-app-updates-itself
  - 2026-10-08-builds-for-testers-design
  - a-session-ends-only-when-the-user-ends-it
  - an-update-hands-the-server-over-when-it-did-not-change
tags:
  - updates
  - sessions
---
# An update restarts the server only when it changed, and can continue what it cut off

## Why

Restarting into an update quits the app, and with it the server that runs
every session Orbital started. A turn in flight is cut off and marked
interrupted; a session parked on a permission card loses the card. Many
releases change only the desktop shell or the web app, so the server did not
need to stop at all. When it does need to stop, the user has to go back to
each cut-off session and ask it to go on.

## What changes

### 1. The server outlives an app restart when it did not change

- Every desktop build carries a **server build id**: a hash of what the
  server runs — its bundle, its migrations, the versions of the packages
  shipped beside it, and the Electron version whose Node runs it. It ships as
  `Resources/server/build-id`; the app passes it to the server
  (`ORBITAL_BUILD_ID`) and health reports it.
- When an update has downloaded, the app reads the build id out of the
  downloaded zip and compares it with the running server's. Equal: the
  restart keeps the server. Different, or either one unknown: the server
  restarts as today.
- The server runs as a detached process (`ELECTRON_RUN_AS_NODE`), not a
  utility process, so it can outlive the app. Before a restart that keeps it,
  the app hands it over (`POST /api/desktop/handover`): the server stops
  watching its parent and waits up to two minutes for a new owner, then stops
  as an orphan does today.
- The app that starts after the update finds a server handed over with its
  own build id and adopts it (`POST /api/desktop/adopt` with its pid and
  version) instead of replacing it. From then on it owns it as if it had
  forked it: it stops it on quit and reports its death. The server reports
  the adopting app's version from then on.
- Nothing else changes for a quit: a quit that is not an update restart stops
  the server as before.

### 2. A restart that stops the server can continue what it cut off

- Before such a restart from the prompt, the app asks the server to remember
  the sessions it is running that are mid-turn: `working`, or `needs_input`
  on a permission card or a question
  (`POST /api/desktop/resume-after-restart`). The list goes to
  `<dataDir>/resume-after-restart.json` with the time.
- The next server reads and deletes the file at start. If it is at most ten
  minutes old, each listed session gets one message, as if typed in the
  composer: "Orbital restarted to install an update while this turn was
  running. Continue where you left off." It is a real user turn in the
  transcript, so the user can see what was sent.
- A plain quit, a crash, and a restart the user did not start from the prompt
  remember nothing; their interrupted sessions read interrupted, as today.

### 3. The prompt says what updates and what it costs

Ready's label names both versions: `UPDATE · ORBITAL 0.35.1 → 0.36.0`.

| case | text | buttons |
|---|---|---|
| the server stays | "Orbital 0.36.0 is downloaded. Only the app restarts; every session keeps running." | Restart |
| the server restarts, nothing working | "Orbital 0.36.0 is downloaded. Its server restarts too; no session is working, so nothing is interrupted." | Restart |
| the server restarts, N working | "Orbital 0.36.0 is downloaded. Its server restarts too: N working sessions stop and pick up where they left off." | Restart when sessions finish · **Restart and continue** |

- **Restart and continue** (primary) restarts at once and continues the cut
  sessions (§ 2). **Restart when sessions finish** waits as today; when it
  fires, sessions parked on a card are continued too.
- The old "Restart now", a restart that cuts turns off and leaves them cut,
  is no longer offered: with continuing available there is no reason to want
  it. A plain quit still does exactly that.
- Everything else about the prompt stays: neutral ink, one message whose
  words swap in place, × installs on quit, Waiting is off the map.

## Scope

- For: everyone on the desktop app who updates while sessions run.
- Lives: on by default. It changes the update prompt, which every user
  already sees, and only for the better: fewer restarts, and none that
  leaves work cut off without a way on.
- An existing user notices: the prompt names both versions; most updates
  restart only the window; the two-button prompt offers to continue.
- Can be set: nothing.

## Phone

Left out on purpose: the prompt and the restart belong to the Mac. The phone
reaches it anyway: during a restart that stops the server its tunnel drops
and comes back as today; one that keeps the server does not drop it at all.
A continued session shows its new turn on the phone like any other. The
server reports the adopting app's version, so a phone sees the Mac's real
version after an update that kept the server. No route is added to the
phone's allowlist: the three new routes are the desktop app's.

## Left to the builder

- The exact hashing of the build id, as long as a change to anything the
  server process loads changes it.
- Watching an adopted server for death by polling its pid.
