---
id: 2026-12-21-armed-alert-design
title: Alert me when this session gets there — a one-shot, noticeable sound the user arms
status: done
type: spec
domain: notifications
related:
  - an-armed-alert-may-be-loud
  - why-orbital
  - 2026-10-08-notifications-off-by-default-design
  - the-connected-phone-notifies-itself
tags:
  - notifications
  - mobile
  - relay
  - harness
  - labs
---
# Alert me when this session gets there

## Problem

Sometimes the user waits for one session to finish so they can give it the
next piece of work. Orbital's notifications are quiet on purpose and apply
to every session; there is no way to say "call me, audibly, when this one
gets there". [[an-armed-alert-may-be-loud]] says why a louder sound is
allowed here and under which conditions.

## Canvas

`Feature - Armed alert.dc.html`, artboards 81a–81i: in situ (81a), the
session bell and its chip (81b), the menu (81c), bells on the steps (81d),
the agent's card (81e), the phone (81f), the template editor (81g), starting
from a template in the start panel and in New session (81h), settings on
macOS, Windows and Linux, Android and iOS (81i). Read 2026-12-21 after its
correction: its notes agree with this spec. Where the canvas notes and this
spec ever disagree about behaviour, this spec wins; the canvas decides how
things look.

The canvas adds one card state this spec takes over: a proposal whose
moment has already passed when the user answers folds to "already
happened" and arms nothing.

## Behaviour

1. **Arming.** A session has a bell, on the Mac and on the phone. Arming
   picks the moments to ring for, any of:
   - when the session stops working,
   - when a harness step is done — any number of steps, ticked in the
     checklist, with the current step marked,
   - when the whole checklist is done.

   The step and checklist choices exist only for a session that follows a
   harness checklist. A session holds one set of armed moments; arming again
   edits that set. A step that is already done cannot be picked. The armed
   state is stored on the Mac's server, so every device shows it, and any
   device can change or cancel it.
   **In the checklist.** Each step of a running session's checklist carries
   its own bell, so a step is armed where the steps are read. It is the same
   armed set as the session's bell shows.

   **In a saved template.** A template's steps can be marked to ring. The
   marks arm nothing by themselves: when the user starts a harness from the
   template — with a new session, or on a session already running — the
   start shows which steps will ring, and the user can switch them off for
   that run. Starting it is the confirmation. A harness the agent attaches
   arms nothing, whatever the template says.
2. **A session that is not working can be armed.** "Stops working" then
   means the end of its next turn.
3. **One ring per moment.** When an armed moment comes, the alert rings
   once and that moment is gone; the others stay armed. Two moments that
   come together (the last step and the whole checklist) ring once. With the
   sound comes an ordinary notification that names the session and what
   happened ("Done", "Needs your input", "Step 3 of 7 done", "Session
   failed").
4. **"Stops working"** covers every way a turn hands back to the user: done,
   a question, a permission request, a harness gate waiting, a failure, or
   the session ending mid-turn. It uses the same settling rule as the
   existing notifications (`NEEDS_INPUT_SETTLE_MS`): a turn that ends only
   for a moment does not ring. A gate that is with its reviewer does not
   ring either.
5. **A step alert** rings when the step is ticked, even though the session
   keeps working. If the session stops for good before its armed steps are
   reached (ended, failed), the alert rings once for that instead, says so,
   and every remaining moment is dropped — the user is waiting on it either
   way. A checklist that is replaced or removed drops its step moments
   without ringing.
6. **Where it rings.** Every paired phone and the Mac.
   - The Mac rings always, including while Orbital is in front and in a
     Focus mode, except when the armed session is the one open in the
     focused window. A muted Mac stays muted.
   - One moment, one notification: where an alert rings for a session, that
     session's ordinary notification for the same moment is not shown beside
     it — skipped after the ring, taken back when it was shown just before
     (`RingReplaces`, within `RING_REPLACES_MS`).
   - A phone rings like any notification with sound: a muted phone or a
     Focus mode keeps it silent. The same exception applies when the armed
     session is open on the phone's screen.
   - The existing "the phone is quiet while you are at the Mac" rule does
     not apply to an armed alert: the user asked for both.
7. **The agent can propose, never arm or ring.** A session Orbital started
   has a tool to propose an alert for itself: one moment from the list
   above, with a short reason. Allow adds it to what is already armed; a
   proposal never removes anything.
   The proposal appears in the transcript as a card: what would ring and
   when, with Allow and No. Nothing is armed without Allow. The tool returns
   at once and tells the agent only that the proposal was shown.
   - Arming, cancelling and ringing are not operations in the control
     catalog (`server/src/control/catalog.ts`), and the Labs switch and the
     sound setting are not among the keys `update_settings` may write.
   - The agent can already write templates and edit a session's checklist
     (`create_harness_template`, `update_harness_template`,
     `harness_save_template`, `attach_harness`, `update_harness`). None of
     these reads or writes ring marks: a mark is written only by the user's
     own route, a template the agent writes or rewrites keeps the marks the
     user set on steps that still exist and gains none, and a step the agent
     replaces in a running checklist loses its armed moment.
   - A step that rang and is reopened does not ring again.
   - A proposal that is not answered when the turn ends stays as a card and
     can still be accepted; a declined or replaced one is inert.
   - An agent with a shell can call the local API like any process on the
     machine; that boundary is the API token's and is not changed here.
8. **Sounds.** The system's own, nothing bundled:
   - macOS: a picker over the system sounds, with a play button. It is a
     setting of that Mac.
   - Windows and Linux: the system's default notification sound.
   - Android: its own notification channel with sound and vibration; the
     user can give that channel any sound in Android's settings, and the
     phone's settings page links there.
   - iOS: the system notification sound.

   On the phone this is already more than the ordinary notification, whose
   sound is off by default.
9. **Only sessions Orbital started.** A terminal session has no bell.
10. **A record in the transcript.** Each ring leaves one ORBITAL row saying
    what rang and when; moments dropped without ringing leave one too.
11. **Turning the Labs switch off** hides everything and clears every armed
    set without ringing.

## Scope

- **Who it is for:** anyone who waits on one session while doing something
  else, at the Mac or away from it.
- **Where it lives:** Labs, off. With the switch off there is no bell, no
  proposal tool and no settings rows.
- **What an existing user notices after updating:** nothing, until they turn
  the Labs switch on.
- **What can be set:** the Labs switch; the Mac's alert sound; which steps
  of a template ring. Nothing else.

## Phone

Built for the phone, and the phone is where it matters most.

- The armed state is a per-session value on the Mac; the phone reads it with
  the session and sets it through one new route on the allowlist
  (`server/src/remote/allowlist.ts`), beside `pinned` and `tags`.
- A connected phone rings from the alert event it receives. A phone that is
  not connected is woken by the relay: the Mac's wake frame carries one new
  flag, "armed alert", and the relay then pushes on the alert channel with
  the system sound instead of the silent one. The relay still sees no
  content.
- **Older parts.** The feature is gated in `MAC_FEATURES`: against a Mac
  that does not have it, the phone shows no bell. A relay that does not know
  the flag pushes its ordinary silent notification; the alert then rings
  only on the Mac and on connected phones.
- No sound file is bundled, so the phone side ships over the air; no store
  build is needed unless the design asks for something native.

## Design outline

- **One decider, on the server.** The server owns the armed alerts and
  decides when one fires: it already sees session status and
  `HarnessService.completeStep`. Firing consumes the alert, publishes an
  `alert` event (session, reason, text) and flags the wake for phones that
  are not connected. Clients only play and show; none of them folds its own
  copy of the rule. The settling rule is shared with `SessionNotifier`
  rather than written twice.
- **Persistence.** Armed alerts survive a server restart. An alert whose
  moment passed while the server was down fires on start if the session is
  found in the state it waited for.
- **Three systems.** Playing a system sound differs per platform; the answer
  lives in `desktop/src/lib/platform.ts`. Windows and Linux cannot be run
  from a Mac and are stated as not run in the PR.

## Reaches

Desktop (server, web, shell), relay, phone app over the air. One PR for all
of it. Versions proposed when the work is done: desktop minor, phone minor,
relay minor.

## Testing

- When an armed alert fires and when it does not: settle rule, reviewer
  gate, step ticked, several steps armed, checklist done, session ended
  before a step, one ring per moment, editing the set, restart.
- The route: token, allowlist, a session that does not exist, a step that
  does not exist.
- That the catalog offers no arming and `update_settings` refuses the new
  keys.
- Templates: marks survive an agent's rewrite only on steps that still
  exist, an agent's write adds none, and a harness the agent attaches arms
  nothing.
- The relay: the flag picks the alert push; an absent flag changes nothing.

## Built 2026-12-21

As specified, with these details and deviations:

- **One decider.** `server/src/alerts/service.ts` owns the armed sets
  (`armed_alerts`), the proposals and the log of what rang (`alert_log`,
  migration `0048_armed_alerts`). It folds the same `sessions` and `errors`
  feed the clients get through `SessionNotifier`, so the settling rule lives
  in one place, and it is told of every harness change. A ring is one
  `alert` event on the `sessions` topic and one notice row in the transcript.
- **The contract** is `shared/src/alerts.ts`: moments, the armed set,
  proposals, the fired alert, and the words. A step is its harness step id;
  a template's step ids are the started checklist's.
- **Rule 3's wording** follows the canvas: "Finished step 2.", not "Step 2
  of 5 done".
- **Rule 5, ending quietly.** A session the user ends while it is not
  working drops its armed moments with a row and without a ring: the user
  did it and is looking at it.
- **Rule 7.** The proposal is the `propose_alert` tool, for sessions Orbital
  started, while the Labs switch is on. Its result carries an opaque proposal
  id, which is how the card finds its proposal; the answer never reaches the
  agent. The alert routes also refuse a request that carries the control
  header (`not_for_agents`), a second guard behind the catalog.
- **Template marks** are `harness_templates.ring_steps`, written only by
  `PUT /api/harness/templates/:id/ring-steps`. The editor saves them with
  its Save, after the template body. A duplicate of a template starts
  without marks.
- **Arming at the start.** New session sends the steps left lit with the
  launch (`ringSteps`), and the server arms them when it attaches the
  harness — a session in a new worktree does not exist yet when the launch
  answers, so the client could not arm it afterwards. The field is ignored
  on an agent's own launch. The start panel of a running session arms
  through the user's route right after the harness is attached.
- **New session on another device of the group** shows no RINGS WHEN DONE
  block: arming there is not built.
- **The ring on the desktop** is decided in the Electron main process
  (`desktop/src/lib/armedAlert.ts`), so several windows ring once. The main
  window reports which session its panel shows; a session open in the
  focused window does not ring. macOS plays the chosen system sound with
  `afplay` and shows a silent notification; Windows and Linux show the
  notification with the system's sound. Not run on Windows or Linux.
- **The ring on the phone**: a connected phone posts one local notification
  on its own Android channel (`ARMED_ALERT_CHANNEL_ID`), with the system
  sound on iOS; a phone that is not connected is woken with `FLAG_ALERT`
  beside `FLAG_WAKE`, and the relay pushes on that channel with sound. A
  relay that predates the flag ignores it and pushes its ordinary silent
  notification. The phone asks for the notification permission when
  something is armed on it, never earlier.
- **Android's sound row** opens the app's notification settings, not the
  channel's own page: opening that page needs native code, and this ships
  over the air.
- **A moment that came while the server was down**, or while it was
  starting, rings once someone can hear it: when this device's first window
  listens, or after `ALERT_RECOVERY_WAIT_MS` on a server with no window,
  whose phones are woken through the relay. A session found stopped then is
  reported as "Stopped while Orbital was not running": nothing says whether
  its turn finished or was cut off.
- **Armed just after a turn ended**, while that turn's report is still
  settling, "stops working" waits for the next turn. An ended session can be
  armed for when it is continued.
- **A session taken on in a terminal** drops what was armed, with a row:
  it has no bell there to show or cancel it.
- **A session of another device in the group**: its bell arms on that
  device, which decides and rings; the ring is passed on, so the device it
  was armed from rings too. Only the deciding device wakes phones that are
  not connected.
- **An agent's launch** cannot carry `ringSteps`: `start_session` refuses
  the key, because an older device of the group does not know that a
  forwarded launch came from a session.
- **The phone's allowlist** has arming and the proposal answers only; the
  phone reads the armed set off the session and has no template editor.
- **Linux**: whether the notification makes a sound depends on the desktop
  environment and was not run; if it does not, Linux needs a player of its
  own in `platformTraits`.
- **The phone's header** no longer has a bell. The Alert row of Session
  details says what is armed and opens the choices
  ([[2026-12-31-phone-session-details-design]]).
- **Canvas deviations**: a long checklist scrolls the whole menu, not the
  steps block; done steps in the menu are dimmed whole; the settings rows
  use the app's control column width; 81d's footer legend is left out.
- **Checked**: the bell, chip, menu, step bells, the Rang row, Settings and
  the template editor in a browser against the canvas; the phone's session
  screen and sheet in a phone-sized browser through a local relay; one live
  session launched from a marked template rang for its step. **Not
  checked**: the sound and the notification in the packaged desktop app, the
  macOS sound picker (a browser shows the info row), anything on a real
  phone, Windows and Linux.

## Open

- Whether the system sounds are noticeable enough on iOS, where the app
  cannot pick one. If not, one bundled sound and a store build follow.
