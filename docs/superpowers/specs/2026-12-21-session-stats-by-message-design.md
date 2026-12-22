---
id: 2026-12-21-session-stats-by-message-design
title: Session stats by message — findings removed, the turn list read as the user's messages
type: spec
status: done
domain: stats
related:
  - 2026-09-20-session-stats-design
  - 2026-09-30-human-wait-tools-design
  - a-rule-names-its-turn-by-uuid
  - why-orbital
  - open-the-transcript-at-a-message-from-stats
tags:
  - stats
  - server
  - web
---
# Session stats by message

## Why

After months of use the per-session stats page (`/stats/session/<id>`) adds
nothing over the quick-stats dialog, so it is not visited:

- **Findings never said anything useful.** Three heuristics (cache burn, obese
  tool result, error loop) and a window-level MCP rule; the panel is nearly
  always empty and, when it is not, not actionable.
- **The turn list cannot be read.** A "turn" is one API request, labelled
  `T23`. Nothing ties it to what the user asked, a 14-minute session has 71 of
  them, and the list shows nine per page while half the panel stays empty.

What works and stays: the split of busy time into the wait categories, the
cost tile and the cost breakdown, the "waiting on you" tile.

## Goals

- Remove findings from the product entirely.
- Make the session page the place that answers "which of my messages took the
  time and the money", which the dialog cannot.
- Use the full height of the page for that list.

## Non-goals

- No change to how busy time, tokens or cost totals are measured.
- No change to the `/stats` overview beyond losing its findings feed.
- No new heuristics, warnings or advice in place of findings.
- Nothing for the phone (see Phone).
- No link from a row into the transcript.

## Anti-goals

- A page that again shows numbers without saying what they belong to.
- Per-message figures that do not add up to the session totals shown above them.

## Approaches

1. **Group on the server, at read time (chosen).** Turns are already computed
   from the transcript when the page asks for the timeline and are never
   stored. The same pass groups them under the human prompt that started them
   and prices each group. Works for every existing session, needs no data
   migration, and the web receives only short excerpts.
2. **Group in the web.** The web has turn timings but no message text; it
   would have to load the transcript beside the stats and re-derive the live
   branch. Two sources that can disagree. Rejected.
3. **Store the groups in `session_stats`.** Saves a reparse on open, costs a
   migration and a `STATS_VERSION` recompute of every session for a page that
   is opened rarely. Rejected.

Delivered as one pull request: the removal and the new page together, after
the design exists in Claude Design.

## Part 1 — findings are removed

Everywhere, including the computation:

- server: the three per-session rules and `sessionFindings` in
  `stats/compute.ts`, `severityOf` in `stats/pricing.ts`, the window-level MCP
  rule and the feed's ageing in `stats/window.ts`, the feed in `api/stats.ts`,
  the `findings` field of both responses, the wording in `control/catalog.ts`.
- database: a migration drops the `findings` column of `session_stats`.
  `STATS_VERSION` is not raised for this — no stored number changes.
- web: `FindingCard`, `FindingsFeed`, `findingCopy`, the finding rows of the
  quick-stats dialog, the findings panel of the session page, the feed on
  `/stats`, the severity styles, and the `?turn=` focus that existed to point a
  finding at a lane.
- site: the demo's fake response for the route.
- docs: ADR `a-rule-names-its-turn-by-uuid` becomes `superseded` by this spec.

A turn keeps its `uuid` as its key in the list.

## Part 2 — the list is the user's messages

### What a message is

A **message** is a human prompt on the live branch (`isHumanPrompt` in
`transcript/liveBranch.ts`) together with every turn up to the next one. Turns
that precede the first human prompt (a resumed or forked session) form one
leading group without text.

For each message the server returns:

- the prompt's entry uuid and timestamp;
- an excerpt of its text: the first non-empty line, cut to a named constant
  length; empty when the prompt carried no text (an image only);
- its turns, as today's `TurnSegment`s;
- time in the four busy categories;
- cost, priced with the same table and the same rules as the session total.
  A subagent's cost belongs to the message whose turn dispatched it;
- context size: what the last turn of the message put in front of the model
  (input + cache read + cache creation tokens).

Usage off the live branch (rewound turns) was billed but belongs to no message.
It is returned as one separate amount so that messages plus that amount equal
the session total exactly. The page shows it as a closing line only when it is
not zero.

The response keeps `turns` out: `messages[].turns` replaces the flat list.
It is the same `?timeline=1` read as today — one reparse serves the page, the
dialog and the context chart; there is no second endpoint.

Rulings *(author's calls)*:

- **Time of a message** is busy time: the sum of the four categories.
  "Longest first" orders by busy time.
- **Exact sums.** A turn has to carry what pricing needs: the 5m/1h split of
  its cache creation, and a subagent run its usage per model. Message costs
  and the off-message amount come from the same reparse, so they add up to
  that pass's total. The stored total in the tile may trail it for a moment on
  a live session; that is accepted.
- **One model per session.** The main thread is priced at the session's
  `resolvedModel`, as the total is, even if the model was switched mid-session.
- **A background subagent** that finishes during a later message still costs
  the message that dispatched it.
- **Grouping needs the prompts.** `computeStats` keeps the live branch as a
  set today and drops the prompt entries; it is extended to keep them.

### The list

- One row per message: when it was sent, the excerpt, the bar of the four
  categories on a scale shared by all rows, total time, cost.
- A row expands to its turns. A turn row names what the turn did — its tool
  calls by name (`Bash`, `Edit`, an MCP tool, a subagent) or "reply" when it
  ran none — with the same bar and time. The `T23` label goes away.
- Orders: chronological (default) and longest first, as today, plus most
  expensive first.
- No pagination. The list fills the height of the page and scrolls.
- Rows are not links. Opening the transcript at a message is left out for now
  (idea `open-the-transcript-at-a-message-from-stats`).
- A live session's last message is still in flight, as today's last turn is.

### Tools and subagents in this session

The panel that replaces findings:

- **Tools**: per tool name — calls, errors, total time — from the session's
  `toolBreakdown`, longest first. Same rows as the `/stats` leaderboard,
  reused.
- **Subagents**: one row per subagent run — its description or type, time
  (the dispatching call's run) and cost (its own sidechain usage at its own
  model's price).

### Context growth

How large the context was at each message, in order, with compactions visible
as drops. One small chart; its place on the page is the design's call. It is
there to show when a session became expensive, with no threshold and no
warning attached.

### The quick-stats dialog

Loses its finding rows. Its SLOWEST TURNS section becomes SLOWEST MESSAGES,
with the excerpt in place of `T07` — the same problem, the same fix. *(Author's
call, not requested.)* Everything else in the dialog is unchanged.

### The `/stats` overview

Loses the findings feed. What the freed space does is the design's call.

## Design

Canvas: `Feature - Stats messages.dc.html`, artboards 80a (`/stats`), 80b (the
session page), 80c (the list's states) and 80e (the quick dialog). It carries
the layout and every visual value; where this spec and the canvas disagree on
how something looks, the canvas wins. Where the canvas draws something the
data cannot give, the rulings below win.

What the canvas adds to this spec, all taken:

- **A step shows its own cost.** A step is one turn. Its cost is its model
  call plus the subagents it dispatched, so the steps of a message add up to
  the message. A cost that rounds to nothing shows a dash.
- **Runs merge.** Consecutive steps that ran the same single tool, with no
  label, fold into one row ("Read ×4") with summed bar, time and cost.
  Subagent steps, labelled steps and replies never merge.
- **One bar scale per session**, ending at the 95th percentile of message
  time rounded up to a whole minute. A longer bar fills the track and is cut;
  its total is read on the right.
- **Messages are counted, not turns**, in the page's and the dialog's
  subtitle; the list header reads "N messages · M steps".
- **`/stats`:** the cache ratio chart moves up into the findings column and the
  tool leaderboard runs the full width with ten rows.
- **Context by message** sits in the title row with "peak" and "now"; a
  compaction is a drop marked "compact".

Rulings where the canvas and the data differ:

- **A step's label.** The canvas names a step "Bash · pnpm build". The server
  adds a short label to each tool call: for `Bash` its `description`, else the
  start of the command; for a file tool the file's base name; for a subagent
  its description. Cut to a named constant length. No label when the input has
  none of these.
- **A step with several tools** (parallel calls in one turn) is named by all
  of them, counted ("Read ×3, Grep"); its label is dropped.
- **† stays where it is today**: the footnote under the list and `local tools`
  in the split. No step is marked — a terminal session does not say which
  step waited on a prompt.
- **Human wait is not in the rows.** A row shows busy time and cost only;
  "Show time spent waiting on you" keeps acting on the tiles.
- **"Outside messages"** shows its cost and a dash for time: rewound turns are
  billed but not timed.
- **A prompt without text** reads "(image)" in the muted italic of "before
  your first message".
- The canvas's open question — keep the heuristics for the error log — is
  answered by Part 1: they are removed.

Settled while building:

- **What opens a message.** An interrupt marker, a task notification and a
  local command's echoed output are not messages, though `isHumanPrompt`
  accepts them; their turns join the message before. A slash command reads as
  `/name args`. What Orbital's composer puts around the typed words (the
  editor's and the browser's context, the attached files) is taken off the
  excerpt.
- **What opens a message, continued.** A message sent mid-turn, which the CLI
  writes as a `queued_command` attachment and no `user` entry, opens one. So
  does a prompt that is only what the composer attached (files, a selection),
  with no text.
- **A subagent's time** is the longer of its dispatching call and the time its
  own sidechain was at work, less the permission waits: a background agent's
  call is answered at launch. The time in front of a later prompt in the
  sidechain (an agent resumed with `SendMessage`) is not work.
- **The closing row says what is in it**: rewound turns, subagent runs no call
  was found for, or both (`unmatchedSubagentCost` on the wire, a part of
  `offMessageCost`).
- **`?timeline=summary`** is the same pass without the steps and the subagent
  rows — the dialog's read, so a poll over a long session stays small.
- **The session page re-reads on a slow beat** while the last message is in
  flight (the session working, or stopped on a question), and once otherwise.
- **The dialog does not pulse** a running message; it reads its time with "…".
- **The dialog's bar** for a slowest message is its four category totals, as
  in the list, not its phases in the order they ran.
- **The session page fills the window** under the bar, so the list and the
  tools panel scroll in place; below a minimum height the page scrolls.
- **A plugin's MCP server** loses the CLI's `plugin_` prefix in a tool's name.

### The wire

`GET /api/stats/sessions/:id?timeline=1` (without `timeline`, `messages` and
`subagents` are empty, as `turns` is today):

```ts
interface StatsMessage {
  /** The prompt's entry uuid; '' for the leading group. */
  uuid: string
  /** 'leading' = turns before the first human prompt. */
  kind: 'prompt' | 'leading'
  /** When the prompt was sent; the first turn's start for the leading group. */
  at: number | null
  /** First non-empty line, cut; '' when the prompt had no text. */
  text: string
  apiMs: number
  localToolMs: number
  mcpMs: number
  subagentMs: number
  /** Sum of its turns' costs. */
  cost: number
  /** What its last turn put in front of the model. */
  contextTokens: number
  /** Compactions that happened during this message. */
  compactions: number
  turns: StatsTurnSegment[]
}

// StatsTurnSegment gains:
//   cost: number            its model call + the subagents it dispatched
//   tools[].label?: string  see "A step's label"

interface StatsSubagentRun {
  useId: string
  description: string
  agentType: string
  ms: number
  cost: number
}

// SessionStatsDetail: `findings` and `turns` go; it gains
//   messages: StatsMessage[]
//   subagents: StatsSubagentRun[]
//   offMessageCost: number   rewound usage + subagent runs that match no call
//   unmatchedSubagentCost: number   the second part of it
```

## Scope

- **Who it is for:** everyone who opens session stats.
- **Where it lives:** on by default; it replaces the old page, there is no
  option beside it.
- **What an existing user notices:** findings are gone from the dialog, the
  session page and `/stats`; the session page lists their messages instead of
  numbered turns.
- **What can be set:** nothing new.

## Phone

Left out on purpose. The phone has no stats screen. `GET
/api/stats/sessions/:id` is on the remote allowlist but nothing the phone
renders calls it, so the changed response reaches no phone and needs no
`MAC_FEATURES` gate.

The phone's bundle does carry the stats modules, unused: `NewSessionScreen` →
`panels/Composer` → `panels/UtilityStrip` → `panels/SessionStatsRow` (and a
second path through `SubagentPanel`) import them for a constant. Whoever one
day renders the stats row or the dialog on the phone meets an older Mac that
still answers `turns` and `findings`, and has to gate it in `MAC_FEATURES`.

## Platforms

Server and web only; nothing in the shell, the keymap or what the server
spawns. No per-platform branch.

## Tests

Worth having: grouping turns into messages (leading group, rewound branch,
compaction, a prompt with no text), per-message cost adding up to the session
total, the migration against an existing database. Not worth having: rendering
of rows and labels.

## Left to the builder

- Matching a subagent's sidechain file to the `Agent` call that dispatched it
  (`docs/domains/subagents-in-transcripts.md`): the sibling
  `agent-<id>.meta.json` names the call, the description and the type, and is
  not read by the stats pass today. A nested subagent rolls up to the
  top-level call. If a run cannot be matched, its cost goes to the off-message
  amount, not to a guess. A subagent's time is the dispatching run without its
  permission wait, as in `toolBreakdown`.
- The excerpt length and how slash commands and pasted content read in it.
- The dialog already reads with the timeline while it is open
  (`panels/SessionStatsRow.tsx`), so slowest messages cost no extra request;
  how many it lists stays what SLOWEST TURNS lists today.
