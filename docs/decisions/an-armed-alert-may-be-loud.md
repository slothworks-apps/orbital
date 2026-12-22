---
id: an-armed-alert-may-be-loud
title: An alert the user armed for one moment may be loud; the agent can only propose it
status: in-force
type: adr
domain: notifications
related:
  - why-orbital
  - 2026-12-21-armed-alert-design
  - 2026-10-08-notifications-off-by-default-design
  - the-connected-phone-notifies-itself
tags:
  - notifications
  - calm
  - mobile
  - relay
---
# An alert the user armed for one moment may be loud; the agent can only propose it

**Decided 2026-12-21**, while designing [[2026-12-21-armed-alert-design]].

## Context

[[why-orbital]] → Silence by default allows "notifications you turned on
yourself, quiet", and rules out reminders that repeat or grow louder. That
fits someone following several sessions. It does not fit one case: the user
is waiting for one session to reach one point, so that they can hand it the
next piece of work, and wants to be called when it gets there. A quiet
notification is easy to miss from another room or with the phone in a pocket.

A louder sound is against the word "quiet". This ADR says why this case is
different, as [[why-orbital]] asks.

## Decision

A sound that is more noticeable than Orbital's ordinary notification is
allowed, under all of these conditions:

1. **Armed by the user, for one session and the moments they name.** Never
   a global switch, never on after an update, never armed for more than the
   moments named. Several steps of one checklist may be named at once. A
   harness template may remember which steps ring, but a session started
   from it is armed only by the user starting it and seeing what will ring.
2. **Each moment rings once.** One play of the sound, then that moment is
   gone. No repeat, no escalation, no "still waiting" follow-up.
3. **Only for what Orbital observes itself**: the session stopped working, a
   harness step was ticked, the checklist is done. Nothing the agent reports
   in words.
4. **The agent cannot arm it or ring it.** It may propose an alert; the
   proposal is a card the user accepts or declines. Arming is not an
   operation in the agent's catalog, and no setting the agent can write arms
   anything.
5. **It overrides the system only on the Mac, and only its Focus.** A Mac
   plays the armed sound itself, so it is heard in a Focus mode too: the
   user armed this moment on this session, and a Focus that swallowed it
   would undo the ask. A muted Mac stays muted. A phone rings like any
   notification with sound: a muted phone or a Focus mode keeps it silent,
   and Orbital asks for no critical-alert entitlement.

The rest of Silence by default is untouched: nothing rings that was not
asked for, and nothing counts or piles up.

## Ruled out

- **A louder global sound setting.** It would ring for every session, which
  is the pressure [[why-orbital]] exists to remove.
- **Repeating until the user looks.** Ruled out by "Waiting is fine"; the
  agent will wait.
- **A moment described in words, rung by the agent** ("when the migration is
  done"). It would make the agent the one that calls the user. Harness steps
  cover the same need with something Orbital sees for itself.
- **Custom sound files.** The system's own sounds are enough for a first
  version and need nothing bundled.

## Consequences

- The relay learns one more bit about a wake: that it is an armed alert. It
  still sees no content ([[the-connected-phone-notifies-itself]]).
- The feature starts in Labs: the reception of a loud sound in a calm tool is
  not known.
- Any later wish to make the alert persistent, repeating or agent-triggered
  needs a new ADR, not an option.
