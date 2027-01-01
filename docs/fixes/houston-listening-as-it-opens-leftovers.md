---
id: houston-listening-as-it-opens-leftovers
title: Houston listening as it opens — what the review left for the next round
type: fix
status: backlog
domain: control
related:
  - 2026-12-30-command-orbital-in-words-design
tags:
  - labs
  - web
---
# Houston listening as it opens: what is left

Found in the review of PR #294, which made Houston listen as it opens on the
desktop. None of it blocks; the first two are what a user sees.

1. **Nothing says that you can type.** While it listens, the card shows the wave,
   the time, Record again and Done; the field and its placeholder are hidden. Someone
   who opened Houston to type has to know that typing works. The phone has *Type
   instead* there. Artboard 88c was drawn for a mic the user pressed, so a cue for
   the take that started by itself is a question for Claude Design.
2. **A refused microphone is tried at every opening.** With Dictation on and the
   microphone not allowed, each opening over an empty field shows "The microphone
   isn't allowed." until Houston closes. It could stop starting by itself after a
   refusal until the mic is pressed.
3. **The switch is the whole group's.** Turned off for a laptop in a shared office,
   it is off at home too. Decide whether *Listen as it opens* should be kept on each
   device (`shared/src/sharedSettings.ts`).
4. **A take in a session's own window is not seen.** `micInUse` knows only its own
   window, so Houston opened in the main one starts a second recording while that
   session's composer is dictating.
5. **`houstonWaits` is exported for nobody** (`web/src/houston/store.ts`): since
   `opensFresh`, only its own file uses it.
