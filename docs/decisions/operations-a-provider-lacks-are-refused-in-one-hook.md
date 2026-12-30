---
id: operations-a-provider-lacks-are-refused-in-one-hook
title: Operations a provider lacks are refused in one hook
type: adr
status: in-force
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
  - a-provider-is-a-driver-under-one-runner
  - helper-queries-run-under-the-sessions-account
tags:
  - sessions
  - server
---
# Operations a provider lacks are refused in one hook

## Decision

One hook before the session routes (`server/src/api/providerGuard.ts`) holds a
table of what each route needs of the session's provider, and refuses what the
provider lacks. The browser, the phone, another member of the group and a
session's own tools all reach a session through these routes, so all of them get
the same answer. A member's session is refused by the member that has it.

The answer is `422` with the error `unsupported_by_provider` and a `message`
that names the operation. Not `409`: clients read a conflict as a session that
has moved on, and the phones already out there say nothing of one when a task
is stopped.

A session whose provider has no driver here, as after a downgrade, can be read
and labelled. Everything that would reach an agent is refused, and nothing
starts Claude in its place.

A route that is not in the table is not refused. A test goes through every
registered session route and fails on one that is neither in the table nor on
its list of routes that ask nothing of the agent.

Two things cannot go by the hook, because they start before there is a session
or outside a request. Starting a session asks the same registry in its route,
and one resumed there needs what its first message needs. Orbital's own questions
about a session (its name, a narration, a handoff, a harness's reviewer, a
harness drafted from it) ask before they send anything, since these run on Claude and another
provider's content must not go there. A question about no session runs on Claude
under a directory of Claude's, whatever the default directory is.

A harness can start with its reviewer on by its template's default, which the
request does not say. Attaching, launching and carrying one therefore ask in
their own code, before anything is attached. Its watcher asks at the end of a
turn, so on a session that lacks it the watcher stays silent.

## Ruled out

- **A check in each route.** The rule would be repeated in every one of them,
  and a forgotten one would look like any other route.
- **Refusing in the runner.** Several operations never reach it: a retitle, a
  narration, a rewind that is only marked. An ended session is not in it at all.
- **Hiding the control and trusting the client.** An older phone or an older
  member shows every control, whatever the session's provider.

## Consequence

A capability the client was not told about counts as there: a missing field, or
a field without that capability, comes from an Orbital that offered it for every
session. The server's refusal is what makes this safe.
