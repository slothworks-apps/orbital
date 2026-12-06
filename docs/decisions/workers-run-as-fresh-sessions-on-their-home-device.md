---
id: workers-run-as-fresh-sessions-on-their-home-device
title: Workers belong in Orbital; each run is a fresh session on the worker's home device
status: draft
type: adr
domain: sessions
related:
  - 2026-12-06-workers-design
  - people-share-workers-through-a-guest-link
tags:
  - workers
  - runner
---
# Workers run as fresh sessions on their home device

## Context

The user wants agents that wake on a schedule, do a repeating round of
work (triage feedback and open a PR, watch telemetry, prepare a new lead)
without any person, keep a journal, and notify only when it matters
([[2026-12-06-workers-design]]).

`docs/why-orbital.md` admits a feature that follows several sessions at
once or closes a gap with the CLI; anything else needs an ADR. The CLI has
`/loop`, which repeats inside one open session, and `/schedule`, which runs
routines in the cloud, away from the user's machine, repositories,
credentials and MCP servers. Neither leaves anything to follow in Orbital.

## Decision

1. **Workers are inside what Orbital is for.** A worker is several streams
   of repeating work, followed in the same place as the sessions, and it
   closes the gap between `/loop` (local but tied to an open session) and
   `/schedule` (unattended but remote). It ships in Labs.
2. **Each run is a fresh session**, started by Orbital through the same
   path as any session it spawns, with the worker's instructions and a
   short memory the worker rewrites at the end of each run. Not one
   long-lived session woken by messages: that one grows until it is
   compacted, and one confused run carries into every later run.
3. **A worker lives on one home device** and runs only there. The other
   devices of the group see and drive it through federation, as they do
   sessions. Not on whichever device is awake: that needs the same
   credentials and checkouts everywhere and invites two devices running
   the same round.
4. **A run never waits for a person.** Questions are denied with an
   instruction to decide or report the run incomplete; the run has a
   timeout; Orbital ends the run's session when it is over.
5. **Run sessions are not the user's sessions.** They are not on the map,
   in the session list or the session notifier, so ending them does not
   break *a session ends only when you end it*. Continuing a run turns it
   into an ordinary session.

## Consequences

- The runner gets a session purpose that changes how decisions are
  handled; that branch must stay narrow and tested.
- The worker's memory is the only state between runs; what it does not
  write down is gone.
- A worker on a sleeping Mac does not run; the answer is a headless
  server, not running elsewhere.
- Orbital cannot enforce read-only production access; the boundary is the
  credentials on the home device.
