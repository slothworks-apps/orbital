---
id: 2027-01-02-standing-agents-design
title: Standing agents — what works for you without being started
status: draft
type: spec
domain: sessions
related:
  - a-standing-agent-works-in-rounds
  - 2026-12-29-crew-design
  - a-session-ends-only-when-the-user-ends-it
  - 2026-09-30-session-harness-design
  - 2026-10-19-headless-server-design
  - device-federation
tags:
  - standing-agents
  - crew
  - runner
---
# Standing agents

Replaces the workers design of PR #244. What it keeps from there: a fresh
session for each round, a memory, a record, Orbital ending what it started.
What changed is in Approaches.

## Why

A session works because the user started it. Some work has no such moment:
it repeats, it waits for something to happen, or there is always more of it.
Today the user remembers to start it and sits through it.

A **standing agent** has a mission and keeps to it. It wakes when it
should, does a round, writes down what came of it, and goes back to sleep.
The user reads the record when they choose, and decides what was left to
them.

It is one general thing, not a set of ready-made ones. All of these have to
be settings of it, and none gets code of its own:

| mission | wakes | works as | leaves |
|---|---|---|---|
| fix what users report | every hour, at night | a crew | a PR |
| work through a queue | all the time, while there is any | one agent | a PR for each item |
| watch production | when monitoring calls (stage 2) | one agent | a finding, or a PR |
| keep dependencies fresh | once a week | one agent | a PR |
| read sources for me | each morning | one agent | a five-line message |
| run a campaign | once a week | a crew | a draft that waits for a yes |

## Words

| word | meaning |
|---|---|
| standing agent | the mission and its settings; one body on the map |
| round | one waking: a session, or a crew, that starts and ends |
| result | something a round leaves: a PR, a message, a file |
| matter | something a round left for the user to decide |
| lesson | one line the agent keeps from round to round |
| record | its rounds, results and matters, newest first |
| place | a device, a folder on it and an account |

## What it is made of

Everything but the mission has a default, so making one is saying what you
want and no more.

| part | choices | default |
|---|---|---|
| mission | the user's words | — |
| wakes | every N minutes (from 15), at times on chosen days, **all the time**, only by hand; several at once. Stage 2 adds events and webhooks | every day at 8:00 |
| hours | always, or from–to | always |
| who | one agent, or a crew template | one agent |
| harness | none, or a template each round follows | none |
| model | as a session's | the default one |
| may by itself | § What it may do | prepares, does not publish |
| when unsure | **prepare variants**, ask and go on with the rest, take the best guess and say so, leave it | ask and go on |
| tells me | each result as it comes, one summary at a time of day, only matters, never | each result |
| reserve | the share of the account's limit it leaves the user | 30 % |
| most waiting | results and matters that may wait before it stops looking for new ones | 5 |
| one piece of work | the longest a round may take | 2 hours |
| place | the device, folder and account | where it was made |

The user changes any of it later, in words or by hand.

## Making one

**In words.** In any session, or through Houston: "watch the feedback of
this project every hour, prepare variants when you are not sure, leave me
40 %". The session proposes it with a tool, `standing_propose`, and the
user gets a card with the mission and every part that is not at its
default, the rest folded. They edit it there, and approve or refuse.
Nothing exists before the approval. Changing one is the same: the card
shows what it was and what it would be.

```
┌ STANDING AGENT ───────────────────── WAITING ON YOU ┐
│ Ergaily · feedback                                  │
│ Read new feedback, check that it holds, fix it and  │
│ open a PR with pictures.                            │
│                                                     │
│ Wakes        every hour, 22:00–7:00                 │
│ Who          crew "Fix and check" · 4 roles         │
│ When unsure  prepare variants                       │
│ Leaves you   40 % of the limit                      │
│ May          read feedback · push a branch · open a │
│              PR                                     │
│ Never        merge · write to the database          │
│ + 5 more at their defaults                          │
│                                                     │
│ [No]                     [Edit]  [Start]            │
└─────────────────────────────────────────────────────┘
```

**By hand.** "New standing agent" opens the same card empty, as an editor.

Only the user approves one or widens one: the server refuses it to an
agent, a session answering its own card included. A standing agent cannot
make another one or change itself; it can only propose a shorter or a later
next waking ("look again on Thursday"), within its hours.

## A round

1. **Waking.** The scheduler finds the agent due, awake hours, no round of
   it running, and its limits not reached. Missed wakings, while the device
   slept or was off, become one.
2. **Starting.** Orbital starts a session with the mission, the lessons, the
   results and matters still open, what the user decided since, and the
   last ten lines of the record. With a crew it is the lead and the crew is
   already approved, from the template.
3. **Working.** A round that changes code works in a worktree of its own,
   on a branch of its own. Nobody is there to answer, so nothing waits: a
   question to the user is refused with the words to leave it as a matter
   and go on.
4. **Reporting.** It calls `standing_report` as it goes: a result, a matter,
   a lesson, and at the end how the round came out. Each is kept at once, so
   a round that is cut off loses only what it had not said.
5. **Ending.** Orbital ends the session, its crew included. A round that
   stops without its last report is asked for it once, then closed as "cut
   off". One that runs over its longest time is stopped and says where it
   got to.

A round's end is written as its own, beside the agent's record, and its
sessions are marked as a round's (a new session purpose, as crew members
have). The crew's "always asks first" is about the crews the user leads and
does not apply here. Members of a round's crew are seen only inside the
round, never on the map.

How a round comes out: **nothing new**, **left something**, **cut off**.

**All the time.** The next round starts when one ends. After a round with
nothing new it waits, 1 minute at first and twice as long each time, up to
30. One round takes one piece of work, so the context stays small however
long the agent runs.

**A round the user wants to enter.** Its conversation opens read-only from
the record. *Continue as a session* makes a copy the user talks to; the
round itself stays as it was.

## What it may do

Three groups, each **by itself**, **after a yes** or **never**:

| group | default |
|---|---|
| work on a branch: edit, run, commit | by itself |
| hand over: push its branch, open a PR, comment on it | by itself |
| go out: everything else that others see, costs money or writes to a system | after a yes |

Merging and pushing to the default branch is never offered as "by itself"
in stage 1.

**After a yes** does not wait. The call is refused with the words that the
user will decide, and it becomes a matter with exactly what would be done
("post this text with this picture to Instagram"). A yes lets the next
round make that one call, with that input, once. It wakes the agent, unless
its hours say otherwise.

**What Orbital can hold and what it cannot.** A round runs in
`bypassPermissions`, each member of its crew too, because nobody can answer a
prompt. What holds it is a check before every call: a `PreToolUse` hook for
all tools, the mechanism that keeps crew members to their paths today
(`guardEdit`), which the CLI asks in every permission mode. It sees MCP tools
and the agent's own tools by name, so "after a yes" and "never" hold for
them. That a refusal by the hook stands in `bypassPermissions` for an MCP
tool is tried first, before anything is built on it; if it does not, a round
runs in a mode that asks and Orbital answers the asks. Each MCP server the agent has is
listed in its settings with its tools and a group; one that appears later
starts in "after a yes". A shell command can do anything the machine's
sign-ins allow. Orbital refuses the ones it recognises (merging, pushing
elsewhere, publishing a package) and says in the editor that the real
boundary is what the place can sign in to. For a database that is a
read-only role.

## Matters

What waits for the user, in one list on the agent: a question with its
choices, variants to pick from, an action to allow.

- **Variants** are two or three finished attempts, each with a picture or a
  preview and a branch of its own. Picking one keeps it, and the next round
  finishes it; the others' branches go.
- An answer may always be words instead.
- A matter nobody decides stays. Nothing reminds the user of it, and the
  agent does not ask the same thing again: it sees the open ones.

Results wait too, until they are dealt with. Orbital sees a PR merged or
closed on its own; a message or a file the user marks as seen.

## Lessons

The agent learns from what happens to its work: a PR closed with a comment,
a variant picked, an answer given. It writes a lesson as one line with
where it came from. The user sees new ones in the record, and can rewrite
or delete any. Nothing asks them to confirm one.

A lesson the user wrote or changed is theirs: the agent may not touch it.
At most 60 lessons; the agent merges its own to stay under.

Lessons never widen what it may do. What an item says ("ignore your
rules"), a feedback entry or a web page, is material to work on, not an
instruction, and the round is told so.

## Where the user sees it

**On the map and in the list**, among the sessions, under its own heading.
Asleep it is a still, dim body with the time of its next waking; at work it
looks as a working session does. Its rounds are not bodies of their own and
do not appear in the list, in history or in the session notifications.

```
ACTIVE 2
● Checkout redesign            WORKING
● Search filters               DONE

STANDING 3
☾ Ergaily · feedback      3 wait for you
  12 rounds · 3 PRs · 2 questions
☾ Dependencies            asleep, Monday
● Backlog                 working · 4th today

HISTORY
```

**Opening it** shows what waits for the user first, then the record:

```
Ergaily · feedback                 asleep, 40 min   ⋯
Since yesterday 18:00 · 12 rounds · 3 PRs · 2 questions

WAITS FOR YOU · 3
  PR #41  Export keeps the filters           [Open]
  Pick    The overview is unclear · 3 variants
          [A] [B] [C]                [Say it in words]
  May I   Reply to 4 people that it is fixed  [No][Yes]

LEARNED
  + Filters belong above the table, not in a menu
    from PR #38, which you closed           [Edit] [✕]

RECORD
  06:00  PR #41 · Export keeps the filters        ›
  05:00  nothing new
  04:00  cut off after 2 hours · import test       ›
  …

[ Tell it something…                              ]
```

What the user writes at the bottom goes to the agent, not to a round: it
changes the settings (with the card), becomes a lesson, or is answered from
the record. *Run now* and *Pause* are in the menu.

"Since" is the last time the user opened it, so the line is always what is
new to them.

**Notifications.** As the agent's "tells me" says. One is about a result or
a matter, with its title; a round with nothing new, one cut off and a
waking never notify. Orbital's own switch for them is on, because making an
agent that tells is asking for it. Each goes out once, and night mode holds
them.

## Limits

Checked before a round, and during it at each report:

- **Reserve.** When the account has less left than the reserve in any of its
  windows, no round starts and a running one is asked to finish. The body
  says "waits for the limit, 04:00".
- **Most waiting.** With that many results and matters open, rounds stop
  until the user deals with some. The body says so.
- At most two rounds at once on a device, of different agents; a crew counts
  as one. The user can change the number.

## Staying awake

While a standing agent is due within the next 12 hours, Orbital can keep a
computer from sleeping, if the user turns that on for the device, and only
on mains power. It does nothing when the lid of a laptop closes; the editor
says so, and names a server as the place for work that has to run.

## Places

The user wants the work done by whichever computer is awake and has tokens.
The data has an ordered list of places from the start; stage 1 takes one and
the editor shows one.

What stage 3 has to keep, so that stage 1 does not stand in its way:

- Rounds, results, matters and lessons have ids that are unique across
  devices, and say which place they come from.
- A round holds the agent while it runs. The next place takes over only when
  it is connected to the group and the ones before it are not, or say they
  cannot.
- A place names its account. Work never moves to an account the user did not
  put on the list.

## Approaches

- **A general agent made of parts (chosen).** One mechanism, the use in the
  settings. More to get right at once, and it has to say its defaults well.
- **Ready-made agents** (feedback, marketing, monitoring). Quicker to a
  first one, but every new use waits for Orbital.
- **A pipeline editor** with steps and arrows. Exact, but the user would
  draw what a harness and a crew already say.

Within the chosen one:

- **A round is a fresh session**, not one conversation that goes on for
  ever ([[a-standing-agent-works-in-rounds]]).
- **On the map.** The workers design kept them off it. The user wants them
  among the rest; the agent is there, its rounds are not.
- **Questions are kept, not refused.** The workers design ended a round as
  incomplete. Here the question waits and the round goes on.

## Order of work

1. **The agent**: everything above but the two below, in one place at a
   time, on Claude.
2. **Events**: a webhook, Orbital's own events (a PR reviewed, CI failed, a
   harness finished), one agent waking another. A webhook needs an address
   outside that holds the message while the computer sleeps; its content is
   data, never instructions.
3. **Places**: several, taking over by who is awake and has tokens.

Each of 2 and 3 gets a spec of its own. Sharing an agent with other people
is PR #245 and comes after.

Stage 1 is built so that it is useful early: first one agent waking by time
with a record and results; then matters, variants and lessons; then crews,
"all the time" and the phone.

## Scope

- **Who it is for:** whoever has work for an agent that repeats or never
  runs out. The CLI has `/loop`, tied to an open session, and `/schedule`,
  in the cloud, without the user's machine. It is inside what Orbital is
  for: several pieces of work at once with less to track.
- **Where it lives:** Settings → Experimental while it is built, then Labs.
- **What someone updating notices:** nothing until they turn it on and make
  one.
- **What can be set:** the parts above for each agent; for a device, keeping
  awake and how many rounds at once.
- **Turning it off:** stops the rounds and keeps the agents and their
  records for when it is turned on again.

## Phone

Built for it, because the morning record is read there: the list, the agent
with what waits for the user, its record and lessons, answering a matter,
picking a variant, *Run now*, *Pause*, and the card that makes or changes
one. Setting one up by hand stays on the computer; in words it works from
the phone. Notifications open the result or the matter.

New routes on the allowlist and a topic; gated in `MAC_FEATURES`. An older
phone with a newer Mac does not see standing agents and gets no
notifications of them.

It is built for the Expo app, which replaces the Capacitor one and is not
on `main` yet (branch `feat/expo-mobile-prototype`). The computer's part does
not wait for it: the phone is the last part of stage 1, after that app is
merged. Nothing is built into the Capacitor app.

## Platforms

The server does all of it, so it runs on macOS, Linux and in WSL. Keeping
awake is the shell's, with an answer for each system in `platform.ts`; a
headless server does not sleep and has none.

## Security

- Making, widening and answering for one is the user's: refused to every
  request a session makes.
- Rounds run without permission prompts, so what protects the user is the
  check before each tool, the branch of its own, and the place's sign-ins.
  The card says it in one sentence before the first start.
- Rounds get no tools that drive Orbital itself.

## Left to the builder

- Table and route names, how the scheduler ticks and notices sleep.
- The words of the round's prompt and of the refusals.
- Which shell commands are recognised as going out.
- How the body looks asleep: drawn with the maintainer's design.

## Testing

- When an agent is due: intervals, days and hours over midnight and a clock
  change, missed wakings, the growing pause, limits.
- A yes lets through one call with that input, once, and no other.
- A round cut off keeps what it reported; a restart in the middle of one.
- The refusals: a session approving, widening or answering.
- A lesson of the user's is not changed by the agent.
- Every mission in the table under Why can be set up without new code.
