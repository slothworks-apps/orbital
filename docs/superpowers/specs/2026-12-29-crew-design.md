---
id: 2026-12-29-crew-design
title: Crew — one body on the map, a team of sessions behind it
status: done
type: spec
domain: sessions
related:
  - 2026-12-29-galaxy-design
  - a-crew-is-a-tree-of-sessions-with-one-contact
  - crew-members-share-a-worktree-by-territory
  - a-crew-proposal-is-a-row-and-members-answer-only-to-their-lead
  - a-codex-member-is-kept-to-its-paths-by-its-sandbox
  - 2026-09-30-a-session-spawns-sessions-design
  - 2026-09-30-session-harness-design
  - a-session-ends-only-when-the-user-ends-it
  - a-subagents-question-is-refused-not-relayed
  - a-phone-feature-waits-for-the-mac-that-serves-it
tags:
  - crew
  - runner
  - map
  - experimental
---
# Crew

## Why

A session can start other sessions and write to them, but each one is
another planet. A larger task split that way fills the map, and the user
becomes the one who carries work between sessions and remembers which of
them is waiting. Subagents keep the map clean, but they live inside one
session.

A **crew** is a group of sessions that works on one task and is one body
on the map. The user talks to one session, the **lead**. The lead splits
the work, hands it to **members** with roles and puts the results
together.

## Words

| word | meaning |
|---|---|
| crew | the lead, its members and their assignments; one body on the map |
| lead | the session the user talks to |
| member | an Orbital session with a role, working for the lead or for another member |
| helper | a subagent of a member |
| role | what a member is for: instructions, model, rights, territory |
| assignment | one piece of work the lead gave a member, with its result |
| board | the crew's list of assignments, readable by all of it |
| territory | the paths an assignment may write to |
| crew template | a saved set of roles and limits |

A crew is a galaxy ([[2026-12-29-galaxy-design]]) with a lead and rules.
A galaxy without a crew only folds ordinary sessions into one body, and the
user writes to each of them. The galaxy is built first; the crew uses its
body on the map and its grouping.

## Agreed

### Shape

- Three levels of sessions: the lead, its members, and the members a
  member starts itself. Any of them can have helpers, its subagents. How
  deep a crew goes is the user's choice, not a rule of Orbital's. The data
  is a tree, so more levels need no migration.
- On the map, members hang on their parent by a dashed line at both levels;
  helpers stay moons.
- Work and results travel only between a parent and its child. Members do
  not write to each other, and nothing skips a level
  ([[a-crew-is-a-tree-of-sessions-with-one-contact]]).
- Members see the board: who has which assignment, where, in which state,
  and its short result. They cannot write to it beyond their own report.

### Starting

- **A new session** can be launched with a crew, from a template or with
  the lead proposing one.
- **A running session** can be made the lead of a crew. It keeps its
  conversation, so a finished design discussion can go straight to work.
- The lead may propose a crew or changes to the picked template. The
  proposal is a card: roles, their rights, and the most members the crew
  may have. The user edits, approves or refuses it, and may save it as a
  template. Nobody starts before the approval.
- Within the approved limit the lead adds members on its own. Above it,
  the card is asked again.

### The user and the crew

- The user writes to the lead only. A member can be opened, read and
  stopped, as a subagent can. There is no setting that allows writing to a
  member.
- **A member's question** goes to the lead, which answers it or asks the
  user.
- **A member's permission request** goes to the user. It is shown in the
  lead's panel with the member's role and what it wants, and on the crew's
  body as waiting. The lead can never answer it.
- When the work is done, members fall asleep and stay readable. The user
  ends the crew, which ends all of it at once. Orbital always asks first.

### Templates and the editor

- Orbital stores crew templates, global or per project, with the scope
  rules of harness templates.
- A template has a name, a description, the lead's extra instructions, the
  limit on members, and roles.
- A role has a name, instructions, a model, a permission mode, whether it
  **writes or only reads**, and an optional default territory and place
  (the crew's worktree or its own).
- A role can be started from an agent in `~/.claude/agents` or the
  project's `.claude/agents`. It is a copy: a later change to the file does
  not reach the role.
- A crew takes a snapshot of its template. Editing a template does not
  change a running crew.
- Two examples come with it: **Large feature** (design, implementation,
  review, tests) and **Brainstorming** (read-only roles with different
  views, the lead moderating). Both can be edited and deleted.

### Files

The assignment names its place and territory; the template or the lead
decides them. When neither says otherwise, members share the lead's
worktree and each writes only in its territory
([[crew-members-share-a-worktree-by-territory]]).

### Harness

Only the lead can have a harness. Its steps are the crew's gates; members
get assignments, not checklists.

## Proposed while writing this spec

These follow from what was agreed but were not discussed. They hold unless
the review of this spec changes them.

### Members of members

- The user approves it with the crew: each role says whether it may start
  its own members. It is on unless the template or the user turns it off.
- **They count.** The crew's limit is the number of all sessions under the
  lead, at any level. Only the lead can ask to raise it.
- The parent of a member hands it work, gets its reports and answers its
  questions, as the lead does for its own members. A permission request
  still goes to the user, shown at the lead with the whole path of roles.
- A member's member never gets a wider mode than its parent, and its
  territory is a part of its parent's.
- Stopping a member asks about the members under it, as stopping the lead
  does.

### Assignments and reports

- The lead's tools: `crew_propose`, `crew_assign`, `crew_send` (an answer
  or a correction to an open assignment), `crew_stop`, `crew_status`.
- A member's tools: `crew_status` and `crew_report`, whose kind is `done`,
  `question` or `blocked`. A report is short and names files instead of
  repeating them.
- A member has one open assignment at a time. A new one after it goes to
  the same conversation, so the member keeps its context.
- The lead may put planned assignments on the board, with what they wait
  for. Orbital does not start them; the lead does, once it is their turn.
- `crew_assign` returns at once; the lead does not wait. The report comes
  as a message from Orbital once the lead's turn is over. Reports that
  arrive meanwhile are delivered together, as one turn.
- A member whose turn ends without a report is handled by Orbital: the
  lead gets the end of its last message, marked as sent without a report.
- Messages between the lead and members are recorded as Orbital's, as the
  harness's are, and the transcript shows whose they are. They never look
  like the user's.

### Staying inside the crew

Today any Orbital session can call `spawn_session` and, through
`orbital_act`, `send_message`, `answer_decision` or `set_permission_mode`
on any other. Inside a crew that would go around the hierarchy and let a
model approve another's permission. So:

- members do not get `spawn_session` or `orbital_act`; a member that may
  have its own members gets `crew_assign`, `crew_send` and `crew_stop` for
  those alone;
- `orbital_act` refuses an operation on a crew member whoever calls it,
  the lead included;
- `AskUserQuestion` from a member is refused with a message that points it
  to `crew_report`, as a subagent's question is refused today;
- the server refuses a user's message to a member, not only the composer.

### Rights

- From narrow to wide: `plan`, `acceptEdits`, `auto`,
  `bypassPermissions`. A role is not offered `plan`: its approval would be
  another thing to ask the user. A role that only reads is kept from
  writing by Orbital, and the interface says "only reads" without a mode.
  A lead in `plan` can propose a crew but not start one.
- A member's mode is the narrower of its role's and the lead's. When the
  user narrows the lead's mode, running members are narrowed too.

### State

The crew's body shows one state, the first that holds:

1. **waiting** — the lead asks the user, a harness gate waits, or any
   member has a permission request;
2. **working** — the lead or any member works;
3. the lead's own state otherwise.

A lead that cannot go on without a member who waits for the user is shown
as waiting for that member, in a quiet grey, and asks for nothing itself.

A finished turn of the lead while members work is not Done and notifies
nobody. Members never notify on their own.

### Lists, search and statistics

- Members are left out of the map, the session list and its counts. The
  server leaves them out, so an older client does not show them either.
- Search finds a member's conversation and opens it inside its crew (not
  built, see As built).
- Statistics count members as the sessions they are. The crew shows the
  usage of all of it together, because every member pays for its own
  context.

### Limits and loops

- When the plan's limit is reached, the crew waits as a whole: one notice
  on the lead, one continuation.
- Orbital counts the messages it delivers to the lead since the user last
  wrote. At a cap the crew pauses and says why. The number is chosen in the
  prototype.

### Restart and the end

- The crew, its assignments and undelivered reports are in the database.
  A member cut off mid-turn is marked interrupted, and the lead is told
  when it next runs.
- The user's Stop on the lead stops its turn, and offers to stop the
  members too.
- End on the crew asks, then ends the lead and every member; Undo brings
  all of them back, but not a turn that was cut off. This keeps
  [[a-session-ends-only-when-the-user-ends-it]] as it is.
- Clear, Hand off, Rewind and Move on the lead are refused while it has a
  crew, with a message to end the crew first. A Fork of the lead is an
  ordinary session without the crew.

### Storage

New tables: `crew_templates`, `crews` (lead, template snapshot, limit,
paused), `crew_members` (crew, session, role snapshot, parent) and
`crew_assignments` (member, text, place, territory, state, report, whether
it was delivered). Conversations stay in the CLI's transcripts; Orbital
stores only what ties them together.

## Out of the first version

- Members on other devices of the group.
- Terminal sessions as members.
- Adding a session that already runs to a crew. It can be put in a galaxy.
- More than three levels of sessions.
- Releasing a member from its crew to become an ordinary planet. This is
  the way to go if reading and stopping a member turns out not to be
  enough, rather than letting the user write into a crew.

## Risks

- **The lead.** A crew whose lead splits work badly costs more than one
  session and does worse. Nothing in the interface can repair that.
- **Territory is not a wall.** See the ADR.
- **Cost.** Several full contexts run at once.

## Order of work

Galaxies come first, with their own spec. Then:

1. **Prototype without an interface**: the crew tools, assignments and
   reports, tried on real tasks and compared with one session using
   subagents. It answers whether the lead splits work well, how long
   reports should be and where the cap belongs. If a crew does not do
   better, stop here.
2. Server: storage, rights, territories, state, restart.
3. The crew on the galaxy's body, the lead's panel and starting a crew.
4. The template editor and importing agents.
5. The phone.

## Scope

- **Who it is for:** developers whose task is too large for one session
  and who do not want to run several by hand. It is inside what Orbital is
  for: following several pieces of work at once, with less to track.
- **Where it lives:** Settings → Experimental → Crew, off by default.
- **What someone updating notices:** nothing until they turn it on.
- **What can be set:** the switch, the crew templates, and of a crew that runs
  its roles with the agent of each, its limit and the lead's instructions.
- **Turning it off:** members at work are stopped, because their limits end
  with the switch, and nothing more is handed out. Members are then listed
  as ordinary sessions, so nothing is hidden with no way to reach it.

## Phone

Built for the phone in part. A crew is one row in the list, and so is an
ordinary group, which unfolds to its sessions. The user
writes to the lead, answers members' permission requests and reads the
list of members with their state. Editing a crew that runs
and removing a member come to it with the rewritten app, and so does making a
session that runs a crew: from a template, or with the lead proposing one.
It was left out at first as desk work, until a user away from the computer
had no way to ask for one. It picks from `GET /api/sessions/:id/crew/templates`,
which leaves the long texts out. Writing templates and editing a proposal
stay on the computer.

It needs a read route for the crew on the allowlist and an entry in
`MAC_FEATURES`. Against an older Mac the phone shows nothing of it. An
older phone against a newer Mac shows a lead that waits as done and does not
notify about it, since it knows no crews; the phone updates first, over the
air, so few will see that.

## Platforms

Nothing in the shell or the keymap. Paths of territories are compared on
the server, which runs on macOS or Linux (WSL on Windows).

## Design

Claude Design artifact `KFq2bwF8pqjf3W8BWNetG9`, file
`project/Feature - Crew.dc.html`, artboards 86a–86j. Inside a crew the
chosen variant is C in 86a: three levels.

Where what was built differs from it:

- In Settings the section keeps the header every other section has; New
  template is in its body.
- Picking "One project" as a template's scope shows a select of projects.
- "Make it a crew…" on a session of another device offers only the lead's
  proposal: the templates are this device's.
- The phone answers members' requests with the card it already has, and a
  proposal there is approved or refused, not edited or saved.
- Archipelago draws no crews, as it draws no groups.
- On Planets a line brightens when work is handed over; the Desk shows only
  the new title.

## As built

What the sections above leave open, or say differently.

### Server

- A crew is named by its lead's id, and exists only once a proposal was
  approved or a template picked
  ([[a-crew-proposal-is-a-row-and-members-answer-only-to-their-lead]]).
- The lead's session carries a summary of its crew: counts, what pauses it,
  the lead's own state, the first line of what it said last, and a
  revision. Its `status` is the whole crew's. Any change in a member raises
  the revision, and a client reads the crew again.
- The first line of what the lead said is kept in memory and is missing
  after a restart until it speaks again.
- Messages wait in a table and go out once the reader's turn is over,
  several as one turn. A member takes a word from its parent into a running
  turn. Nothing goes out while the reader waits for a decision, a limit or
  a setup, while the crew is paused, or after the user stopped the reader.
- A crew pauses after a set number of rounds the lead went without the
  user (`CREW_ROUNDS_CAP`). Writing to the lead, or Continue, lets it go on.
- After a restart nothing is sent until the crew next runs. A member that was
  cut off then has its parent told; so it is after an Undo of End and after
  Crew is switched back on.
- A member whose process ends in the middle of its turn is reported to its
  parent as blocked, and so is one that a message did not reach.
- Writing to the lead ends any pause, the user's own too.
- Territories are compared without case, and a member's rights stay with the
  tree it was given wherever it goes.
- The retention sweep keeps members as long as their lead and deletes them
  with it.
- The phone reads a shorter crew (`?brief=1`): without the texts of roles and
  assignments and with the newest assignments only, to fit one frame.
- A role that only reads runs in `auto` at the widest, otherwise in
  `default`; Orbital refuses its edits.
- Leading needs the provider's `crew` capability, which only Claude has: a
  lead's own edits are refused while a member works in the same paths, and
  Codex offers no moment to refuse one. Being a member needs `crewMember`,
  which Claude and Codex have
  ([[a-codex-member-is-kept-to-its-paths-by-its-sandbox]]).
- A role names its agent, or none for the lead's, whoever starts it. A
  member's account and model are those of the nearest one above it on the
  same agent.

### Changing a crew that runs (2027-01-01)

Before, a crew could only be added to through a proposal. Now the user
changes it: *Edit crew…* in the crew's menu on the computer. The phone's
routes are there (`allowlist.ts`); its screen comes with the phone app that
is being rewritten, gated on this version.

- What can change: the roles, the most members, when members sum up
  ([[2027-01-02-a-crew-keeps-its-members-small-design]]), and what the lead is told.
  `GET` and `PUT /api/sessions/:id/crew/setup`, by the user only.
- A role keeps its id, and by it the change reaches its members: rights and
  mode at once, instructions with the next message they get, so nobody is
  woken for it. An agent, a model and a place hold for members started from
  then on.
- A role that is taken out starts nobody. Its members keep it.
- The lead is told at once what the crew is now, and not to start anyone
  because of it. An idle lead takes a turn for that.
- A change is refused when the crew was changed since it was read.
- *Remove…* ends one member and those under it, and frees its place and its
  paths. The member that waited for its result is told at once. Its conversation stays readable. `crew_assign` and `crew_send`
  refuse it by name.

### Left out

- Search does not find members' conversations. They are read from the crew.
- A member can be removed, which ends it, but not released to go on as an
  ordinary session; switching Crew off lists all of them as such.
- A member's own worktree stays after End, because its branch may not be
  merged.
- The line saying a request was answered lasts until the page is reloaded.
- The lead's own question is answered in its transcript, not in the list of
  requests.
- The comparison with one session using subagents, step 1 of the order of
  work, was not made. Crew is experimental until real use answers it.

## Testing

- The crew's state from the states of its sessions.
- Territories: overlap, paths outside the worktree, symlinks, release.
- The rights a member gets from its role and lead.
- The refusals under "Staying inside the crew".
- Delivery of reports: together, after a restart, never twice.
- Ending and undoing a whole crew.
- The limit, rights and territories of members under a member.
