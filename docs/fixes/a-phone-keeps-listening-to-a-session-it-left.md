---
id: a-phone-keeps-listening-to-a-session-it-left
title: A phone can keep listening to a session it left
status: backlog
type: fix
domain: mobile
related:
  - a-message-is-lost-while-a-session-opens
tags:
  - websocket
  - relay
---
# A phone can keep listening to a session it left

Found by reading, in the review of the 0.58.0 release. Nothing wrong is
shown; the cost is traffic over the relay.

A screen pushed over session A keeps A selected. When a tapped notice leads
from it to session B, `wireSelection` (`web/src/mobile/boot.ts`) does
nothing, because B's own `select()` is to take over. If that never runs (B's
provider is unknown to this build, or the user goes back while B's cached
transcript is being read), going on to the list lets go of nothing: A stays
selected and its topic keeps coming until another session is opened.

Going to the list from any screen should clear a selection that is not the
session shown.
