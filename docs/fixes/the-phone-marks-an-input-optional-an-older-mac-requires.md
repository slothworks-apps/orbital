---
id: the-phone-marks-an-input-optional-an-older-mac-requires
title: The phone marks a harness input optional that an older Mac still requires
status: backlog
type: fix
domain: mobile
tags:
  - mobile
  - harness
  - versions
---
# The phone marks a harness input optional that an older Mac still requires

## What happens

From phone 0.32.0 an input whose label says "(optional)" is optional
(`web/src/mobile/newSession.ts`), with no `MAC_FEATURES` gate. A Mac before
0.56.0 reads only the hint, so it still requires that input. Phone 0.32.0
against Mac 0.55.0, a template input labelled "Ticket (optional)" with no
hint, left empty: the phone enables Start, the Mac answers 400 "Ticket
(optional) is required", and nothing starts.

## Fix

Gate the label rule on the Mac's version (`MAC_FEATURES`, 0.56.0), so against
an older Mac the phone keeps the field required. It goes away by itself once
Macs are on 0.56.0.
