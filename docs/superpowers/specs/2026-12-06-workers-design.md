---
id: 2026-12-06-workers-design
title: Workers — agents that wake on a schedule, work alone and keep a journal
status: draft
type: spec
domain: sessions
related:
  - workers-run-as-fresh-sessions-on-their-home-device
  - 2026-12-06-sharing-workers-design
  - 2026-10-19-headless-server-design
  - 2026-10-19-member-grants-design
  - device-federation
tags:
  - workers
  - runner
  - remote
---
# Workers

ADR: [[workers-run-as-fresh-sessions-on-their-home-device]]. Part 1 of 2;
part 2, sharing a worker with other people, is
[[2026-12-06-sharing-workers-design]], and this part is built so that part 2
only adds to it (§ 12).

## Why

Some work repeats and needs judgement every time it comes round: reading
new product feedback and fixing what is a bug, watching telemetry for
something going wrong, preparing a welcome pack for a new lead. Today each
round is a session the user has to remember to start and then sit through.

A worker does the round on its own, on a schedule, without asking anyone
anything, and writes down what it did. The user looks at the journal when
they choose to and hears from a worker only when the worker decides that
something is worth it: a PR is ready, the telemetry looks bad.

Examples the user gave, all to be possible with this part:

- **Feedback.** Hourly, read new feedback in the production database of a
  product, judge each item, and for a bug find it, fix it, open a PR and
  notify.
- **Health.** Read the telemetry and notify when something looks wrong.
- **Leads.** When a new lead has filled in the form, prepare the basics for
  that company and send the invitation.

## Goals

1. A worker is a definition: name, instructions, working directory,
   schedule, and the device it runs on.
2. Each run is a fresh session Orbital starts itself, with no human in the
   loop. A run never waits for an answer.
3. Every run leaves one journal entry: when, why it started, how it ended,
   a one-line summary, links (a PR), and the transcript behind it.
4. A run notifies only when the worker says so.
5. Workers are listed on their own, beside the sessions, on every device of
   the group, the phone included.
6. A worker can run on a headless server (a VPS) as well as on a Mac.

## Non-goals

- Triggers other than time and a manual "Run now" (webhooks, file watches,
  database listeners). The schedule polls; a lead found an hour late is
  fine for every example above.
- Moving a worker from one device to another (export and import may come
  later).
- Running one worker on whichever device is awake.
- Enforcing that production access is read-only (§ 7).
- Sharing with other people: part 2.

## Anti-goals

- **A worker that blocks on a person.** A run that sits in `needs input`
  for hours is the failure this feature exists to avoid.
- **Noise.** A worker whose quiet runs send notifications, badges or map
  movement breaks *Silence by default* and *You look when you choose to*
  (`docs/why-orbital.md`).
- **Runs on the map.** Worker runs are not the user's sessions; they do not
  appear as planets, in the session list, in the session statistics or in
  the session notifier.
- **A worker that writes to production.** The worker's only route to
  change anything is a branch and a PR the user merges.

## Scope

- **Who it is for:** anyone who already hands repeating work to Claude
  Code: triage, monitoring, reports. The CLI covers part of this with
  `/loop` (inside one open session) and `/schedule` (cloud routines without
  the user's machine, repositories or MCP servers). A worker runs locally,
  with what the user's Claude Code has there, and is followed in the same
  place as the sessions. That is what puts it inside what Orbital is for
  (ADR).
- **Where it lives:** **Labs**, behind `workers_enabled`, a group-shared
  setting (`shared/src/sharedSettings.ts`), so the switch turned on at the
  Mac also turns on the VPS that runs the workers.
- **What someone notices after updating:** nothing until they turn the
  Labs switch on. Then a Workers list appears beside the sessions; empty.
- **What can be set:** per worker, everything in § 1; globally, the number
  of runs at once (§ 4) and whether worker reports notify (§ 8).

## 1. A worker

Table `workers` (drizzle, new migration):

| column | what |
|---|---|
| `id` | uuid; unique across devices, because part 2 sends it to other people's devices |
| `name` | one line |
| `instructions` | the prompt every run starts from |
| `cwd` | working directory on this device |
| `claude_dir_id` | which Claude directory runs it (as a session's) |
| `model` | optional, as a session's |
| `schedule` | JSON, § 3 |
| `worktree` | boolean; run in a fresh git worktree (§ 6). Default on when `cwd` is a git repository |
| `run_timeout_min` | default 30 |
| `notify` | boolean, may this worker notify; default on (creating a worker that reports is asking to be told) |
| `memory` | text the worker carries from run to run (§ 5); the user can read and edit it |
| `paused` | boolean |
| `created_at`, `updated_at` | |

A worker lives on the device that created it: its **home device**. It is
never copied to another member. Other members and the phone see it and act
on it through federation (§ 9), the same way they see that device's
sessions. Creating a worker on another member is creating it there, through
that member's route, exactly as starting a session there is.

## 2. A run

Table `worker_runs`:

| column | what |
|---|---|
| `id` | uuid |
| `worker_id` | |
| `session_id` | the run's session |
| `trigger` | `schedule`, `manual`, `catch_up` |
| `started_at`, `ended_at` | |
| `outcome` | `quiet`, `reported`, `incomplete`, `failed`; null while running |
| `summary` | one line, from the worker, or Orbital's reason for `failed` |
| `details` | optional markdown from the worker |
| `links` | JSON array of `{ label, url }` (a PR) |

Outcomes:

- **quiet** — the worker looked and found nothing that needs the user.
- **reported** — the worker found something and reported it. Notifies when
  the worker's `notify` is on (§ 8).
- **incomplete** — the worker could not finish without a person and says
  why. Never notifies; it is visible in the list (§ 10).
- **failed** — Orbital ended the run: timeout, crash, the SDK refused to
  start, the worker ended without reporting twice (below). Never notifies.

The journal keeps the last 1000 runs of a worker; the transcripts behind
them follow the retention setting like any session's. An entry whose
transcript has been swept keeps its summary, details and links.

## 3. The schedule

`{ kind: 'interval', minutes }` (at least 15) or
`{ kind: 'daily', times: ['08:00', '13:30'], days: [1..7] }` in the home
device's local time, or `{ kind: 'manual' }`. My call: these two cover
every example, and a cron parser is either a new dependency or code to
maintain; cron can be added as a third kind later without migrating.

A `WorkerScheduler` in the server (its own one-minute timer) starts every worker that is due, not paused, and has no run in
progress. Next due time for an interval is the last run's start plus the
interval; for a new worker, now.

**Missed runs.** After the server starts, or the Mac wakes from sleep (a
tick finds that more than two minutes passed since the previous one), a
worker that missed one or more due times gets one `catch_up` run, not one
per missed time.

**Usage limits.** When the limits service says the Claude directory is at
its limit, a due run waits for the reset. Nothing is written to the journal
for the wait; the list shows the next run time.

## 4. How a run runs

The scheduler starts runs through the same `launchSession()` the New
Session route uses. It is a closure inside `server/src/api/routes.ts`
today; extract it into its own module so the scheduler can call it. With:

- `purpose: 'worker_run'` (new `SessionPurpose`), and the worker id stored
  on the session (`sessions.worker_id`, new nullable column).
- `permissionMode: 'bypassPermissions'`. A worker must not stop on a
  permission prompt; its safety comes from what it can reach (§ 7).
- the worker's `cwd` (or the run's worktree, § 6), `claudeDirId`, `model`.
- a system prompt appendix (through `systemPromptOption`) that says: you
  are a worker named X; no person is watching this run and nobody will
  answer a question; decide yourself or end the run as incomplete; your
  memory from earlier runs is below; finish by calling `worker_report`.
- the first message: the worker's `instructions`.

At most **two** runs at once per device (a setting, `workers_max_parallel`).
A due worker beyond that waits for the next tick.

**No question waits.** In `Runner.decide()`, a session with purpose
`worker_run` never parks a decision:

- `AskUserQuestion` is denied with a message telling the worker that
  nobody is there to answer, and to decide or report `incomplete`.
- Permission asks are allowed, as `decide()` already does under
  `bypassPermissions`; the worker's boundary is what it can reach (§ 7).
- Plan mode is not offered: `EnterPlanMode` and `ExitPlanMode` are in the
  run's `disallowedTools`. A plan approval that parks anyway (today
  `decide()` parks it in every mode) is denied like a question, in the
  same `worker_run` branch.
- `show_view` with `wait`, and the harness's human gates, are not offered
  to worker runs.

**Ending.** The run ends when the worker calls `worker_report` and its turn
ends. If a turn ends without a report, Orbital sends one follow-up message
("finish with `worker_report`"); a second turn without it ends the run as
`failed` with the summary "ended without a report". After
`run_timeout_min` the run is interrupted and ends as `failed`
("timed out"). Either way Orbital then ends the session; a run session never
lingers in `needs input`.

A run session is not the user's session, so ending it is not the
*a session ends only when you end it* rule being broken: it never appeared
as theirs (ADR). The user can **Continue** any run from its journal entry,
which reopens that session as an ordinary one: its `purpose` is cleared and
it appears on the map like any other.

## 5. The worker's tools

Added to the `orbital` MCP server of worker runs only
(`server/src/runner/spawnTool.ts`):

- `worker_report({ outcome: 'quiet' | 'reported' | 'incomplete', summary,
  details?, links?, memory? })` — writes the run's journal entry. `memory`,
  when given, replaces the worker's memory (capped at 8 000 characters;
  longer is refused with the cap in the error so the worker shortens it).
- `worker_journal({ limit? })` — the worker's last runs (outcome, summary,
  links, time), so it does not report the same PR twice.

The memory is the worker's own notes ("last feedback id seen: 4812",
"PR #31 is open for the login bug"). The journal is the record for the
user. Neither is a transcript of the earlier runs.

## 6. Git and worktrees

A worker that fixes code must not touch the user's checkout. With
`worktree` on, each run gets a fresh worktree of `cwd` on a new branch
`worker/<worker-slug>/<run-date-time>` from the default branch, through
`server/src/worktree`. After the run the worktree is removed; the branch
stays only if the run committed to it. Pushing it and opening the PR is the
worker's own work, with the `gh` the device has.

## 7. Read-only production access

Orbital cannot see whether a database or an MCP tool is read-only, so it
does not claim to enforce it. What the worker can reach is what the home
device gives it: the Claude directory's settings and MCP servers, the
repository's `.mcp.json` and `.env`. The worker editor says so in one line
next to the instructions, with the advice to give the worker a read-only
database role or a read replica. On a VPS that holds only those
credentials, that is the boundary.

## 8. Notifications

When a run ends as `reported` and the worker's `notify` is on, the server
publishes a `worker_report` event on a new hub topic `workers` with the
worker, the run, the summary and the first link.

- **Desktop:** the desktop's notifier shows it as a native notification
  (title: worker name; body: summary). Clicking it opens the run's journal
  entry. Off under a new key `notify_worker_reports`, default **on**: the
  user asked for exactly these events by creating a worker that reports.
  It sits with the other notification settings.
- **Phone:** `DeviceWatcher` (`server/src/remote/deviceWatcher.ts`) sends a
  wake push for it, under that phone's own `notify_worker_reports`. The
  same quiet-at-the-Mac rule applies. The push opens the journal entry.
- **Never notified:** `quiet`, `incomplete`, `failed`, a run starting.
- New: `SessionNotifier` (`shared/src/notifications.ts`) and the
  `DeviceWatcher`'s session notifications learn to skip sessions with
  `purpose: 'worker_run'`, so a run never produces a `done` or
  `needs input` notification. Neither looks at `purpose` today, so the
  session frame on the `sessions` topic must carry it (or a
  `workerRun` flag); the list routes already filter `harness_draft`
  sessions out (`routes.ts`), and `worker_run` joins that filter.

## 9. Across the group

- **Routes** (all under `/api/workers`, on the allowlist in a new grant
  group `workers`, default on — every member of a group is the same
  person):
  - `GET /api/workers`, `POST /api/workers`, `GET/PATCH/DELETE
    /api/workers/:id`
  - `POST /api/workers/:id/run` (Run now), `POST /api/workers/:id/pause`,
    `POST /api/workers/:id/resume`
  - `GET /api/workers/:id/runs?before=&limit=`
  - A run's transcript is the run session's, through the session routes
    already on the list.
- **Topic** `workers` on `memberMayWatch`: the list with each worker's state
  (running, last outcome and time, next run) and the `worker_report`
  events.
- **Federation:** `FederationService` subscribes to each member's
  `workers` topic and republishes its workers stamped with `machine`, as it
  does with sessions. The Workers list shows every member's workers, each
  with its device.
- **Control:** the catalog (`server/src/control/catalog.ts`) gets
  operations for the routes above with `labs: 'workers_enabled'`, so a
  session can create or run a worker on any member with `machine`.

## 10. What the user sees

The visual design is drawn by the maintainer; this is the content.

**Workers list**, beside the sessions (where exactly is the design's call;
not a new map layer). One row per worker:

```
Ergaila feedback        VPS     hourly     ✓ quiet · 12 min ago   next 14:00
Telemetry watch         VPS     every 30m  ● running
New leads               Mac     08:00 Mo–Fr ↗ reported · today 08:04
```

The last outcome is shown as a word or a quiet mark; `incomplete` and
`failed` are visible in the row, not raised anywhere else. Paused workers
say so.

**Worker detail:** the definition (editable), memory (editable), Run now,
Pause, Delete, and the **journal**, newest first:

```
Today 13:00  schedule  reported  Login fails for SSO users — PR #42   [PR] [transcript]
Today 12:00  schedule  quiet     3 new items, all feature requests
Today 11:00  schedule  failed    timed out after 30 min              [transcript]
```

An entry opens its details and the run's transcript, read-only, with
**Continue** (§ 4).

## 11. Phone

The phone gets the Workers list, the worker detail without editing the
definition (Run now, Pause and Resume are there), the journal and the run
transcripts, and the `worker_report` push. Editing instructions and
schedule on a phone keyboard is left out on purpose; worth reconsidering
once workers leave Labs. It reaches the phone through the routes and topic
of § 9 and the relay. Gated in `MAC_FEATURES` as `workers` with the first
desktop version that serves the routes; against an older Mac the phone
shows no Workers list.

## 12. What part 2 builds on

So that sharing with other people adds to this part instead of changing it:

- Worker and run ids are uuids, unique across devices and people.
- Every worker route is scoped by worker id, and every run session carries
  `worker_id`, so a guest's access can be checked per worker, including the
  transcript routes.
- `workers` topic frames are per worker, so the host can filter them per
  guest.
- The `worker_report` event carries everything a notification needs; a
  guest device notifies from it without calling back.
- The home device is the only place a worker runs and is edited, so a guest
  edits it there, like a group member does.

## Approaches considered

- **One long-lived session per worker, woken by a message.** Its context
  keeps growing and gets compacted every few runs, and one bad run poisons
  the next. Ruled out for a fresh session per run with an explicit memory
  (ADR).
- **The worker as a `/loop` inside a session.** Ties a worker to an open
  session and the CLI's process; ends with it.
- **Claude Code's cloud routines (`/schedule`).** No access to the user's
  machine, repositories, credentials or MCP servers, and nothing to follow
  in Orbital. Complementary, not a replacement.
- **Run on any awake device.** Every device would need the same credentials
  and checkouts, and two devices could run the same round. Ruled out for
  one home device.

## Left to the builder

- Where the Workers list sits and how it looks (with the design).
- The exact wording of the system prompt appendix and the deny messages.
- The scheduler's tick and sleep detection details.
- Whether `worker_journal` also returns `details`.
