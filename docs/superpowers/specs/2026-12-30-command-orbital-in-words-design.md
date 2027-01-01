---
id: 2026-12-30-command-orbital-in-words-design
title: Houston — say or type what you want, and Orbital does it
type: spec
status: active
domain: control
related:
  - 2026-12-29-voice-dictation-design
  - 2026-10-13-orbital-controls-itself-design
  - an-orbital-session-drives-orbital-through-a-catalog
  - orbitals-own-questions-go-to-the-sessions-provider
  - why-orbital
  - the-window-runs-houstons-steps
  - take-back-a-message-sent-by-houston
  - houston-listening-as-it-opens-leftovers
tags:
  - labs
  - server
  - web
  - mobile
  - desktop
---
# Houston

The feature is called **Houston** everywhere: the command field, its Labs row and
its Settings section. The name does not explain itself, so the Labs row and the
section carry a line under it: "Say or type what you want, and Orbital does it."

The look is drawn in `Feature - Houston` on the design canvas, artboards 88a–88j
(§ Design). Points marked *(proposed)* were not discussed yet. Phase 1 is built;
§ As built says where it differs.

## Why

Dictation puts speech into a composer. Everything around the conversation —
starting a session, finding one, telling another one something, attaching a
harness, a setting — still takes clicks and typing: on the phone on the move,
at the Mac with the hands busy, or simply when one sentence is faster.

Both ends exist: Whisper turns speech into text, and the catalog
(`server/src/control/catalog.ts`) names what Orbital can do. What is missing is
the middle: understanding a sentence, showing what will happen, and doing it.

## Goals

- One command field, typed or spoken, on the desktop and the phone.
- In time every action that can be done by hand; built in phases.
- No action the user did not mean.

## Non-goals

- A conversation. A command is understood on its own; only an answer to Orbital's
  question, about a choice or a failed step, knows what came before it.
- Answering questions ("what is waiting for me?"). A later idea.
- Searching inside conversations. Sessions are found by their basics.
- Always listening, or a wake word.

## The trial

32 Czech commands, spoken by a synthetic voice, transcribed by the full
Whisper model, understood by one tool-less model call given the lists of
projects, sessions, tags and harnesses. Each ran once.

| | typed | spoken | median time to understand |
|---|---|---|---|
| Sonnet | 31/32 | 30/32 | 2.3 s |
| Haiku | 30/32 | 26/32 | 2.7 s |

- Transcription adds about 1.1 s with the model loaded.
- None of Sonnet's misses was a wrong action. Haiku, in an earlier round on a
  worse transcript, once proposed a new session instead of finding one.
- Names of projects were heard right mostly when Whisper was given them.
- Not shown by it: a real voice, noise, the phone's microphone.

So the model is Sonnet.

## Behaviour

### A command

1. The user opens the command field and types, or taps the mic and speaks. The
   mic works as in the composer (its states, ending, errors).
2. Spoken text lands in the field and is understood at once; the user can edit
   it and send it again. What was heard stays visible with the result.
3. Orbital answers with one of: **done**, **a plan to confirm**, **a choice**,
   or **not a command**.

The field never guesses whether a text is a message to the open session: the
composer writes to the session, the command field commands Orbital. "This
session" is the one open when the field was opened.

### What waits for a click

Orbital's own code decides, never the model. Every operation has a class; one
without a class counts as *confirm*. `update_settings` is classed per key.

| class | what happens | for example |
|---|---|---|
| at once | done, with Undo | open a session or a view, rename, pin, tag, model, a look setting |
| starts work | by the setting below | start a session, send a message, attach a harness |
| confirm | waits for a click, always | end a session, stop a turn, delete a tag, delete old sessions, permission mode, answering a permission |

- A confirmation is a click or a tap, never a spoken "yes".
- **Undo** puts back the value from before the command *(proposed: offered
  until the field is closed or the next command is given)*.
- A new session waiting for a click shows its folder, model, harness, tags and
  first prompt, all editable, and can be opened in the full New Session dialog.
- A message waiting for a click shows its session and its text, editable.
- The first prompt and a message are the user's own words; only a clearly misheard
  word is mended. A message is turned to speak to its session ("tell push queue to
  rebase" is sent as "rebase"), with nothing added and nothing left out.
- Ending a session always waits for a click, and says that what it is doing now
  stops. It has Undo: the session is reopened, the stopped work does not come back.
- A tag that does not exist is always asked about, whatever *Starting work* says.
- A sent message has no Undo ([[take-back-a-message-sent-by-houston]]).

### A choice

When a name matches nothing or several things about equally, or the action is
not certain, Orbital asks one short question with options to click, and does
nothing before that. No option fits: the user edits the text or closes.

### Several steps

One command can hold several steps ("start a session in X, tag it Y and pin
it"). Later steps can refer to the session an earlier one started.

- A list always waits: it is shown whole, a step can be opened, changed or left out,
  and one click runs it. Steps that cannot be undone are marked.
- While it runs, *Stop after this step* lets the current one finish. Closing the
  field does not stop it; the result comes as the usual notice.
- A step that fails stops the list, a single step included. Orbital says in plain
  words what failed and why, what was done and what was not run, and asks how to
  go on, with options to click: another way to do it where there is one ("that
  folder is gone: start it in the main checkout?"), try again, skip the step and
  do the rest, or leave it. The user can also type or say something else instead.
- The other ways come from one more model call, given the command, the steps and
  the error. They are checked and classed like any proposal, and none runs before
  a click. Without an answer from the model, try again, skip and leave it remain.
- Skip is not offered when a later step needs the failed one (tagging a session
  that did not start). What was done stays done; nothing is rolled back on its own.

### Opening and closing

- It listens as soon as it is opened, unless something waits there, a draft included;
  closing it throws the recording away. On the desktop *Listen as it opens* turns that
  off, and then it listens when the mic is pressed.
- On the desktop, typing or pasting while it listens throws the recording away and goes
  into the field. Going to another window ends the recording, and its words wait in the
  field for Run. It does not start by itself while a composer is recording.
- Closed, it keeps an unfinished command and what waits for a click. A finished
  answer goes.

### Finding a session

By title, folder, tags, state and last activity. Ended sessions
count too. Sessions without a title and those in temporary folders are left out.

### Errors

Said in the field, which keeps the text: nobody is signed in, the usage limit is
reached, the Mac is unreachable, no answer in time. Nothing is retried on its own.
A step that failed is § Several steps.

## Settings — Houston

A section of its own, shown once the Labs switch is on.

| setting | values | default |
|---|---|---|
| Starting work | ask first / run when it is clear | ask first *(proposed)* |
| Listen as it opens (desktop) | on / off | on |
| Shortcut from anywhere | off / a key combination | off |
| Radio chatter | off / on | off |

"When it is clear" means one matching project or session and no option to
choose from. It never covers the *confirm* class. More settings come from use.

**Radio chatter** is an easter egg: Houston's own lines sound like mission radio
("Roger, session is go", "Orbital, we have a problem"). Only the wording changes,
never the look, and there is no sound. What failed and why, the options, and what
a confirmation is about to do keep their plain words beside it. It is left to the
implementation and is not part of the design.

## From anywhere on the desktop *(proposed)*

A system-wide shortcut opens the command field in a small window over whatever
is in front, without bringing the whole of Orbital forward. A result that needs
the full app (an opened session) brings it forward.

- A key combination goes through Electron's `globalShortcut`. A double press of
  Control alone does not: Electron's accelerators need a key besides the
  modifiers. It would take a native listener for the whole keyboard and the
  system's permission for it, so it is left out.
- The shortcut works while the desktop app runs, its window closed included.
- Windows and Linux: the same, with their own default. On Wayland a global
  shortcut depends on the desktop's portal; where it is refused, the setting
  says so. To be verified on each system.

## How it works

- `POST /api/command` takes the text and the open session's id and answers with
  a proposal. It changes nothing. The call has no tools and leaves no transcript
  (`askOnce`).
- The answer is checked against the lists that were sent and the operations
  offered: an unknown name, key or value becomes a choice or an error, never a call.
- **The client runs the steps** through the same routes its buttons use, so
  validation and grants are the same as for a click.
- Titles and names come from conversations, so they are data to the model. What
  a title says can at most produce a wrong proposal, never a run outside the classes.
- Whisper gets the names of projects, tags, harnesses and models with the user's
  vocabulary when the recording is a command.
- What only the window can do (open a session, a view) is added beside the
  catalog, as operations of the client.

### What leaves the machine

The recording does not. The command, the names of projects, tags and harnesses,
and the titles of sessions go to Claude under the default profile, on the
user's plan, about 5,000 tokens a command. Labs says so at the switch.

A title comes from its conversation, and a conversation never
reaches another provider by Orbital's own doing
([[orbitals-own-questions-go-to-the-sessions-provider]]). So a session of
another provider, or of another account, is sent without its title, by folder
and state only.

## Phases

1. The field, typed and spoken, desktop and phone; the classes, choices, several
   steps, Undo; start a session, find and open one, send a message; the session's own
   actions: harness, tags, model, name, pin, stop, end. One release.
2. The small window and the shortcut from anywhere.
3. Settings and the rest of the catalog.

## Phone

**Built for the phone too**, with the same rules. The field and its mic have to
be usable with one thumb.

- `POST /api/command` joins the allowlist. It only proposes; each step then goes
  through its own allowlisted route, so a phone without a grant cannot do by
  command what it cannot do by hand. Operations it lacks a grant for are not offered.
- Gated in `MAC_FEATURES`: against an older Mac the field is not there.
- The microphone permission shipped with dictation, so no native build is expected.

## Platforms

Typing works on every system. The mic is there only where dictation is.

## Scope

- **Who it is for:** anyone who runs several sessions and wants to start, find
  or steer one without going through the screens.
- **Where it lives:** Labs, off.
- **What an existing user notices after updating:** a new row in Labs, and Houston
  marked as off in Settings → Shortcuts. Who already had Houston and Dictation on also
  notices that on the desktop the microphone starts when Houston is opened. That is on by
  default because speaking is what Houston is opened for and the phone does the same;
  typing ends it, and *Listen as it opens* turns it off.
- **What can be set:** § Settings.
- **What it adds to the screen:** once on, a button beside Search. Search finds and opens; Houston does. One field for both would have to guess
  whether a text is searched for or carried out.

## Design

`Feature - Houston`, 88a–88j. The canvas wins on look, motion and wording, except:

- ⌘J is taken (*Next session needing input*), so Houston opens on **⌘⇧K**, beside ⌘K
  for search. No ⌥ with a letter: on many layouts it types a character.
- Ending a session is not marked "can't be undone" and has Undo.
- A message is not rewritten beyond who it speaks to.
- *Radio chatter* is not drawn: a plain switch row in Settings → Houston.

## As built (phase 1)

- **The client says what other devices run.** The Mac that is asked knows only its own
  sessions, so the request carries the sessions of the group's other devices, as this
  window holds them. The phone sends all of its sessions, and the Mac drops its own.
- **One tag.** A session wears one tag, so the forms choose one; 88e draws two.
- **Navigation goes last in a list**, since opening a session or a view leaves the screen
  the rest would report to. One such step alone closes the field.
- **A session that asks something takes no message.** The form offers Open instead of
  Send; in a list the step fails with that reason. A text would otherwise answer the card.
- **A started session is not opened by itself.** Done has Open.
- **The main window only.** A session's own window has no Houston.
- **On the phone** *Starting work* and *Radio chatter* follow the Mac and are changed there. Stats and the
  error log are not opened: they are the Mac's screens. The button is left out while no
  device is awake. A take cut by leaving the app waits in the field for Run.
- **Run when it is clear** also needs the message or the first prompt to be in the user's own
  words, give or take a misheard one (`inTheirWords`); otherwise it waits for the click.
- **The provider, model, effort and mode of a new session belong together.** What the
  command names decides the provider (a provider, a model or a mode); the rest is what that
  provider last ran on in the folder, as New session opens it. A mode that never asks is
  used only when it is named.
- **A session of another device goes by its title only when both devices are known to be on
  one account**, read from the plan limits each device reports. Otherwise by its folder.
- **A harness is picked only for a session on the device that answers**: the templates of
  another device are not known to it.
- **On the phone every new session names its device**, the one that answered, so a list
  stays on one Mac even when the phone's default changes while it runs. Tag ids are
  translated on the way there and back (`GroupFederation`).
- **The phone has no notices**, so what a list did, with its Undo, waits in the field until
  it is opened again.
- **Closing on the desktop while it listens** throws the recording away, as on the phone.

## Prompt for Claude Design

> Design **Houston**, a command field for Orbital: the user says or types what they want
> ("start a session in the relay project and tag it infra") and Orbital does it.
> It is not a chat and keeps no history. It is separate from the composer, and
> must never be mistaken for it. Where it sits and how it opens is yours to decide.
>
> Draw it for the desktop, and for the phone, used with one thumb. Also draw it as
> a small window of its own over other apps, opened by a system-wide shortcut.
>
> States:
> 1. Empty, ready to type or speak. Also without a mic, where dictation is missing.
> 2. Listening, and transcribing: reuse the mic's states from "Feature - Voice dictation".
> 3. Understanding, about 2–3 seconds. What was heard is readable and editable.
> 4. Done, with Undo. One step, and several.
> 5. A new session waiting for a click: folder, model, harness, tags, first prompt,
>    all editable, and a way to the full New Session dialog.
> 6. A message to another session waiting for a click: which session, the text.
> 7. Something that cannot be undone waiting for a click (end a session, delete a tag).
> 8. A list of several steps confirmed by one click, those that cannot be undone marked.
> 9. A question with 2–4 options, and one with none ("no such project").
> 10. A step failed: what failed and why, what was done, what was not run, and a question
>     how to go on, with options (another way, try again, skip it, leave it) and room to
>     say something else. For one step, and in the middle of a list.
> 11. Not a command, and an error (limit reached, Mac unreachable). The text stays.
>
> Also: the Settings section "Houston", with the line "Say or type what you want, and
> Orbital does it." under the name (starting work: ask first / run when it is
> clear; the shortcut, off by default) and the Labs row that turns the feature on, with the same line, and
> says what is sent to Claude.
>
> Constraints: calm — nothing blinks, no countdowns, waiting is not an alarm, no sound.
> Take no height from the transcript. No permanent new panel. The name is a light touch:
> no mascots, messages in plain words. All colour themes, and
> both the Planets and Desk map themes.
