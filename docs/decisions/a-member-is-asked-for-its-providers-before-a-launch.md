---
id: a-member-is-asked-for-its-providers-before-a-launch
title: A group member is asked for its providers before a session is started there
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - operations-a-provider-lacks-are-refused-in-one-hook
tags:
  - sessions
  - group
  - providers
---
# A group member is asked for its providers before a session is started there

A launch on another device is `POST /api/sessions` sent to it. An Orbital from
before there were providers ignores a `provider` in it and starts Claude: on the
user's work, on another plan, without a word.

## Decision

A launch that names a provider other than Claude is preceded by
`GET /api/providers` on that device (`federation/launch.ts`), for the browser's
launch, `spawn_session` and a handoff alike. No such route, no such provider, or one
that is not ready: the launch is not sent, and the answer is 422
`provider_unavailable` with a sentence. The device checks again when the launch
arrives. A launch on Claude is sent as before.

## Ruled out

- **Comparing versions.** The device can have the version and not the switch, or not
  `codex`.
- **Checking what was started from the answer.** By then Claude has the prompt.
- **A route of its own for other providers.** A second way to launch, to be kept in
  step with the first for good, for the sake of versions that go away.

## Consequence

- One more round trip for such a launch.
- A phone launches on its Mac directly, so it asks `macSupports('providers')` itself.
