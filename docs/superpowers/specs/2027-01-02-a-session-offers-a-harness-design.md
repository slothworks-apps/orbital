---
id: 2027-01-02-a-session-offers-a-harness-design
title: A session offers the harness that fits
type: spec
status: done
domain: sessions
related:
  - 2026-09-30-session-harness-design
  - 2026-10-02-harness-redesign-design
  - an-agent-cannot-answer-for-its-own-harness
tags:
  - harness
---
# A session offers the harness that fits

A harness template is used only when the user remembers it. This makes the
session remember: when the work it was asked for is the work a template
describes, it offers the template, or starts it where the user lets it.

## What a session knows

A session starts with the templates it may use in its instructions: number,
name, description and inputs, its project's first, then the global ones, at
most 20. Drafts and other projects' templates are not among them, nor is one
an agent wrote or changed until the user saves it in the editor, nor one whose
gates a reviewer decides where the session's agent cannot have a reviewer. A session
that runs already learns of a new template only after it is started again; a
call checks the templates as they are at that moment.

The description is what the agent decides by, so it has to say what work the
template is for. Without any template there is no text and no tool.

## Who says yes

The template carries it (`agentStart`), in its editor under How it runs,
"When an agent finds that it fits the work":

| value | in the editor | what happens |
|---|---|---|
| `offer` (default) | Ask me | a card in the session; it starts once allowed |
| `auto` | Start it | it starts without asking |
| `never` | Leave it | no agent is told of it; the user starts it |

Gates wait for the user, or for the reviewer, with every one of them.

`auto` still asks when something the agent filled in goes into a step's verify
command: Orbital runs that command itself, without a permission prompt, so its
final text is the user's to allow.

## The offer

`harness_start(template_id, why, inputs?)` is a tool of the main session.

- The card is the permission card of the call: the harness's name, why it
  fits, how many steps it has and how many wait, then what the agent filled in
  and the steps with the command each one runs. It is shown in every permission
  mode, bypass included, and only the user answers it, never an agent.
- Another permission prompt may come while it waits: that one is shown first
  and the card comes back after it. Another session's message waits too.
- The call waits for the answer. Allowed, its result is the kickoff, so the
  agent goes on in the same turn.
- One no is enough: the same template is not offered again until the user
  writes to the session, when they may be asking for it after all. What the user typed with the no reaches the agent. An
  interrupted card is not a no.
- A required input left out, or a template changed while the card waited,
  starts nothing and says why. A harness the user starts from the panel
  meanwhile is the one the agent follows.
- The first step has no message of its own, so "go back here" has no place in
  the conversation to rewind to for it. Bells marked on steps are not armed:
  arming is the user's (`an-armed-alert-may-be-loud`).

A member of a crew gets none of this: its work comes from the lead.

## Scope

- For: who repeats the same kind of work, release after release.
- Lives: with harnesses, a regular setting that is off by default.
- An existing user notices: nothing. Templates from before the update are at
  `never` until the user changes them; new ones start at `offer`.
- Can be set: per template, as above.

## Phone

It reaches the phone as it is: the card is a permission card, which every
phone version already draws and answers, and the notification is the one for
a waiting permission. The phone does not edit templates, so who may start one
is set on the Mac.

## Ruled out

- **A rule in CLAUDE.md.** It works only where the agent thinks of it, and
  consent would be a sentence rather than something the server holds.
- **The provider's own permission prompt.** In bypass mode it is not shown,
  so "ask me" would mean "start it".
- **A row in the database, as a crew's proposal is.** The offer comes at the
  start of the work, which cannot go on without the answer; a waiting call
  needs no table, no route and no card of its own.
