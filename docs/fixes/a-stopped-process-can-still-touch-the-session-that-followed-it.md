---
id: a-stopped-process-can-still-touch-the-session-that-followed-it
title: A stopped process can still touch the session that followed it
status: backlog
type: fix
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
tags:
  - runner
  - lifecycle
---
# A stopped process can still touch the session that followed it

Found while the Claude driver was split out of the runner. All of these were
there before the split and were carried over unchanged. The first four were
reproduced with a fake query on the code from before and after it.

A session keeps its id when it is ended and woken again. Work of the old
process that is still under way then finds the new one under the same id.

1. **A false "needs you".** `Runner.onTurnOver` is not guarded after the
   driver measured the context. A turn ends, the user presses End while the
   measurement runs, a message wakes the session: it goes to `needs_input` in
   the middle of its new turn, and `onTurnEnd` fires.
2. **A card of the old process.** `decide` looks the session up by its id. A
   stopped process that still asks shows its card on the new session, and
   replaces a decision waiting there.
3. **A start that throws leaves a ghost.** When the SDK's `query()` throws at
   once (no native binary, say), the session stays registered as `working` with
   no process. Every retry ends in "resume collision", and a sent message is
   lost silently.
4. **Stop, End and a revive in quick succession.** `interrupt()` does not check
   after its wait that it still holds the same session. How often the timing
   allows it is unknown.
5. **A rewind over a hung process.** `stopAndWait` cannot kill a process that
   was already released, so it times out every time. Read in the code, not run.
6. **`dispose()` leaves timers.** Only the sleep timers are cleared, not those
   of a cancelled hold, of hooks and of paced text. Read in the code, not run.

The first two need the `state` they belong to, checked after every wait, rather
than the id. The third needs the registration undone when the start throws.
