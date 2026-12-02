---
id: group-member-session-shows-no-context-gauge
title: A group member's session shows no context gauge — this Mac knows no window for its model
status: done
type: fix
domain: sessions
related:
  - revived-session-shows-no-context-gauge
  - context-usage-has-one-source
  - models-come-from-the-sdk
tags:
  - map
  - models
  - device-group
---
# A group member's session shows no context gauge — this Mac knows no window for its model

Reported live: with two Macs in a device group, Mac B shows neither the
map's context arc nor the detail panel's context bar for sessions running
on Mac A. B's own sessions show both.

## What actually happens

The numerator arrives. The federation republishes A's sessions whole, and
on B `GET /api/sessions` carries `contextUsedTokens` for them.

The **denominator** does not. `contextWindowFor` (`web/src/lib/models.ts`)
resolves the window against the catalog and the learned map of the Mac the
page is served by — B's. The two Macs ran different accounts: A's sessions
ran Fable (`claude-fable-5-2`), B's catalog has no Fable row and B never
learned a window for it. No window, no gauge — by design
(`docs/decisions/models-come-from-the-sdk.md`: no invented denominator).

The same holds for any model one Mac has run and the other has not, and for
the phone, which reads the catalog of the Mac it is paired with.

## Fix

The session carries its own window. `toApiSession` sets `contextWindow`
from the learned map of the device that runs the session (`contextWindowOf`
in `server/src/models/catalog.ts`: learned exact id, else the documented
seed), keyed by the model that actually ran. The federation passes it on
untouched. `contextWindowFor` tries it first and falls back to the local
catalog when it is absent — a session of a Mac without this fix.
