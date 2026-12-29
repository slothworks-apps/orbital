---
id: 2026-12-29-more-than-one-ai-provider-design
title: "More than one AI provider: Codex and others beside Claude Code"
type: spec
status: active
domain: sessions
related:
  - ai-provider-compatibility
  - why-orbital
  - runner-pins-the-session-id
  - helper-queries-run-under-the-sessions-account
  - a-paid-slothworks-relay-with-push
  - operations-a-provider-lacks-are-refused-in-one-hook
  - record-claude-sessions-for-the-tests
  - try-codex-sessions-before-a-release
tags:
  - sessions
  - server
  - sdk
---
# More than one AI provider

## Why

Models of different vendors are good at different things: OpenAI's agent makes
images, Claude writes the code around them. Orbital should let one person run
both side by side and have the sessions work together. What each vendor's agent
can do was read in [[ai-provider-compatibility]].

## Goals

- A session runs on one provider, chosen when it starts.
- Sessions of different providers work together through what sessions already
  have: starting one another, reading a conversation, sending a message.
- Claude sessions behave exactly as before. This is proven by tests written
  before the code is split.
- A new provider is a new driver, not a new copy of Orbital's session logic.

## Not goals

- Switching a session from one provider to another.
- An agent loop of our own over model APIs.
- A new delegation mechanism. A session still starts another only when the user
  asks for it.
- The same features everywhere. A provider offers what it has.

This would be a failure even if it worked: a provider's gap that shows up as
odd behaviour rather than as a missing control, or a Claude session that says
"needs you" when it does not.

## Approaches

| | what | trade-off |
|---|---|---|
| **A. One runner, a driver per provider** (chosen) | Status, queue, sleep and decisions exist once; a driver translates events and says what it can do | Cuts into the 4,000 lines every Claude session depends on, hence the tests first |
| B. A runner per provider | Claude's code stays untouched | About 40 members written again for each provider, drifting apart |
| C. Others imitate the Claude SDK behind `QueryFn` | Fastest first result | Whatever does not fit Claude's shapes behaves oddly; a spike only |

Everything over ACP was ruled out as well: Claude would lose edited approvals,
MCP control, pinned ids and terminal sessions.

## Order of work

**Where it stands:** steps 1 to 3 are built. Codex stays in Experimental until it was
tried with a real account ([[try-codex-sessions-before-a-release]]). Steps 4 and 5 are
not begun.

Steps 1 and 2 are one PR, reviewed together; each later step is its own. Steps 3
to 5 each get their own spec first; this one fixes what they share.

1. **Safety net:** recorded Claude sessions, replayed in tests.
2. **Split:** the Claude driver, common tool actions, the provider field.
3. **Codex**, in Experimental.
4. **Antigravity**, over ACP.
5. **Grok Build**, once its move to version 2 has settled.

## Step 1: the safety net

Today `server/test/runner.test.ts` drives the runner with fake SDK messages
written by hand. Those tests stay. What they cannot show is whether the fakes
match the CLI, so recordings join them.

**Recorder.** A development script, not part of the server, so nothing of it
ships. It builds the `Runner` as the replay does, with the real SDK behind a
wrapper, and plays a scenario: a short module that sends, answers, interrupts
and waits for a state, never for a time. The same module drives the replay. The
wrapper writes one JSONL file per started query, in a folder per scenario: every
message out of the SDK, every message into it, every control call with its
answer, and every callback the SDK makes (`canUseTool`, hooks) with what Orbital
answered, in order and with a relative time.

**Scenarios.** Short, on a small throwaway project:

1. a plain answer with streaming, then a second turn
2. a tool call allowed, and one denied
3. an edit, a new file and a failed command
4. a question with options, answered
5. a plan, approved
6. a message sent while a turn runs
7. an interrupt during an answer, and one during a tool call
8. a subagent, with its own tool calls
9. a background shell that outlives its turn, then ends
10. `/compact`, and a command the CLI answers itself (`/context`)
11. stop, then resume with the next message
12. a fork, and a rewind

A usage limit, a lost login and a Stop hook that hangs are hard to provoke, and
input edited while approving needs a connected editor; the hand-written tests
keep covering them.

**Replay.** A fake `queryFn` plays a recording back: it yields the SDK's
messages in order and stops wherever the recording has something coming from
Orbital (a sent message, a decision, a control call) until the test has done
it. It drives the `Runner` together with the real task tracker as `index.ts`
wires it, not a stub: whether a session with background work "needs you" is
decided by the two together. The test compares, against a stored file:

- everything published on the hub, by topic
- every runner callback with its arguments
- the start options on a fixed list (`cwd`, mode, model, resume, fork and rewind
  fields, tool names allowed and refused, the names of hooks and MCP servers).
  `env` is never recorded or stored: it is the server's whole environment.

Clock, ids and sequence numbers are fixed. A difference fails the test and is
shown as a diff. Expected files change only on purpose, in a commit that says
why.

**Privacy.** The repository is public. Recordings are made under a Claude
profile of their own, with no plugins, MCP servers or hooks but those a
scenario needs, in a folder with a neutral name. A script then replaces home
paths, the user name, email, account and organisation ids, and fails on any it
still finds. A person reads each file before it is committed.

**What was built.** The recorder, the scenarios, the replay and the cleaning
script, proven on a hand-written recording. The scenarios were not recorded: that
needs a Claude profile kept for it, which the maintainer chose not to set up.
The split therefore rests on the hand-written recording, the runner's own tests
and a comparison of the old and new app on one made-up conversation. What a fake
cannot show, how a real CLI behaves, is checked by using the build with real
sessions before the merge. The recordings can still be added at any time
([[record-claude-sessions-for-the-tests]]).

## Step 2: the split

No visible change. Three parts, in this order.

### 2a. The Claude driver

New directory `server/src/providers/`: `types.ts` with the interface,
`claude/` with the driver.

- **The runner keeps** the session registry, the turn queue, sleep, status,
  decisions, publishing and its public members and callbacks, so nothing that
  uses the runner changes.
- **The driver takes** building the SDK options, decoding every SDK message,
  the tool server's SDK wrapper, the wording the CLI is recognised by, and
  Claude's own mechanics: Stop hooks, the held compaction mark, truncating
  resumes.

Three places need the line drawn more finely:

- **Stop hooks.** The runner learns one general idea, a *held turn*: the answer
  is finished and something still keeps the turn open. The driver reports it
  held, with the notice to show and whether it can be cancelled, and released.
  The runner owns what follows from it: the message waiting behind, the
  hand-over to the next turn, the status and the turn edges. Reading hook events
  and cancelling a hook stay in the driver.
- **Callbacks with Claude's payloads.** `onEntries`, `onTaskEvent`,
  `onRateLimit` and `onTurnUsage` stay as they are in 2a: the event carries the
  payload, and the runner passes it on without reading it. 2b's expected files
  change only for what it makes neutral and for the added `action`. In 2b
  `onRateLimit` becomes neutral: it carries the use of a window, a shape the
  limits already had. The other three stay Claude's until step 3 brings a
  second producer to shape them by: `onTurnUsage` has one reader, which takes
  one number per model from it, while `onEntries` and `onTaskEvent` are pinned
  as they are by the runner's tests.
- **Tools given to sessions.** Notes, views, alerts, progress and the harness
  keep the SDK's tool type in 2a and hand it through. Step 3 replaces it with a
  plain definition, when the MCP server needs one.

`simulateCompaction` moves to the Claude driver. `runner.ts` keeps exporting the
names tests import from it.

```ts
interface ProviderDriver {
  readonly id: ProviderId; // 'claude' | 'codex' | …
  readonly capabilities: Capabilities;
  start(opts: DriverStart, host: DriverHost): DriverSession;
}

interface DriverSession {
  events: AsyncIterable<DriverEvent>;
  send(turn: UserTurn): void;
  interrupt(): Promise<void>;
  close(): void;
  // Optional, each paired with a capability:
  setModel?; setMode?; commands?; contextReport?; stopTask?; mcp?;
}

interface DriverHost {
  /** Parks the agent until the user answers. */
  decide(request: DecisionRequest): Promise<DecisionResult>;
}
```

`DriverEvent` covers: ready (provider's session id, model), text and thinking
deltas, a complete message, turn began, turn ended (with usage and why), agent
busy or idle, a task changed, context used, compaction, limit, login lost,
commands changed, a turn held or released, a rewind taken or refused, error.
Every event that belongs to a subagent names it.

The names above are a starting point. What is fixed is where the line runs:
beyond the exceptions above, no SDK type or tool name on the runner's side of it, and no status, queue or hub
in a driver.

`QueryFn` stays as the Claude driver's own test seam. That is what lets
`runner.test.ts` and the recordings carry on across the split. **In 2a no
assertion and no expected file may change**; the setup of a test that reaches
into the runner's private methods may.

### 2b. Tool calls as actions

A driver adds an `action` to each tool call it reports; the raw name and input
stay beside it. Kinds: shell, file edit (with the change), file read, search,
web, subagent, question, plan, image, MCP, other. The action stays short: a
command and the texts of an edit are read from the input, never sent twice (adr
a-tool-call-carries-a-short-action).

The places that read Claude's tool names (transcript rows, permission card,
IDE diff, walkthrough, stats, the map's recent tools, media, the harness
reviewer) read the action instead. Background task tracking and the harness's
automatic approval of its own commands stay on Claude's names: both are Claude's
mechanics until another provider has them.
The transcript parser fills it for history, so a live row and a reloaded one
agree. An older Mac sends no action: the phone then derives it from the raw
name as it does today.

### 2c. The provider, stored and sent

- `sessions.provider` and `claude_dirs.provider`, default `claude`;
  `sessions.provider_session_id`, null when it equals `id`. The browser keeps
  minting `id`, so it can subscribe before the launch.
- `ApiSession` carries the provider and its capabilities. The UI hides a
  control by capability, never by the provider's name.
- Cost goes by the provider, not by the model's name. Claude sessions are priced
  as today, an unknown or missing model as Sonnet included. A session of another
  provider without a known price has an unknown cost, and a total that contains
  one says it is partial. Both are added fields, so an older phone still reads
  the numbers.
- The server refuses an operation the session's provider lacks, with a message
  that names it, so an older phone or group member cannot do harm.

Settled while building it:

- **Capabilities** (`shared/src/providers.ts`): `setModel`, `setMode`,
  `commands`, `contextReport`, `stopTask`, `mcp`, `rewind`, `fork`, `compact`
  and `helperQueries`. Each hides at least one control that exists. Step 3 adds
  its own when a control needs one.
- **`helperQueries`** covers Orbital's own questions about a session: its name,
  a walkthrough's narration, a handoff's summary, a harness's reviewer. They run
  on Claude today, so a driver may claim it only once they can run on its own
  provider.
- **A session without the field**, or whose field does not name a capability,
  has it: it comes from an Orbital that offered it for every session.
- **The refusal** is a `422` with `unsupported_by_provider`, given in one place
  ([[operations-a-provider-lacks-are-refused-in-one-hook]]).
- **A provider without a driver here** has no capabilities. Its sessions are
  read and labelled, and nothing starts Claude on them.
- **Cost**: a session's cost has `known`, a total has `costPartial`. An unknown
  cost is zero in the number fields. The average per session counts only
  sessions with a known price, and two totals are not compared when either is
  partial. How this is worded on screen is left to the visual design; until
  then the interface shows the number alone.
- **`provider_session_id`** exists and nothing writes it yet: Claude runs under
  the id Orbital chose.
- **A directory of another provider** is stored and listed, but Orbital reads no
  Claude files in it and hands no Claude environment out for it. Whatever runs
  on Claude without a session of its own (a harness draft, the duplicate check)
  goes to the default directory while that is Claude's, else to the first one
  that is.
- **Usage limits** are read only for sessions and directories of Claude's.
  Another provider's session waits for a reset only when its own report names
  the time.

Left to step 3, since it needs a second real provider: a new session's fallback
to the default directory may land on one of another provider, and a fork or a
spawn sent to another device does not say which provider it is for. Two places
still speak Claude's words:

- `turnEnded.error` carries Claude's name for a turn that ended on a usage
  limit. It needs a neutral "limit reached" beside `loginLost`.
- The walkthrough counts its folded calls by the tool's raw name. It needs the
  kind of the action.

## Step 3: Codex, as complete as its agent allows

The aim is that a Codex session lacks nothing in Orbital that Codex itself can
do. Whatever is missing is missing in Codex, not left for later.

### How it is driven

- Through `codex app-server` over stdio, using the `codex` the user has
  installed. Orbital does not bundle it and never reads its tokens. Logging in
  can be started from Orbital, and Codex performs it (`account/login/start`).
- Sign in with ChatGPT is not used: its documented setup has no image generation
  and no readable limits.
- `experimentalApi` is on. Plan mode, questions and background tasks need it.
  Each is a capability of its own, so if a Codex release breaks one, that one
  control disappears and the session goes on.

### What it gets, in this order

Each part is its own PR, and all of them stay in Experimental until the last.

| part | contents |
|---|---|
| 3a. A working session | start, resume, streaming, a message into a running turn, interrupt, approvals, diffs, reasoning, images in and out, model and effort, context usage, Orbital's own tools, `provider` in `spawn_session` |
| 3b. Control | permission modes switched mid-session, plan mode with approval, questions, background tasks with stop, subagents as moons with their transcript, compaction |
| 3c. History | fork, rewind of the conversation, history and search, stats and estimated cost, titles, terminal sessions on the map and taking one over |
| 3d. Account | login, several profiles (`CODEX_HOME`), usage limits and going on after one, MCP servers with status and login, skills and commands, hook notices |

The phone gets each part together with the Mac.

### Where Codex works differently

- **Orbital's tools** reach Codex over an MCP server on `127.0.0.1`, with a
  token per session that dies with it. The handlers are the ones Claude's
  sessions use. Without them a Codex session could not answer the session that
  started it.
- **Permission modes are Codex's own**, named in its words. They are not mapped
  onto Claude's four, since Codex asks only when its sandbox policy requires
  it, and a borrowed name would promise a check that does not happen. A child
  session started across providers begins in the provider's default mode, or in its
  planning one under a parent that may change nothing, asks before each change, or runs
  in a mode Orbital does not know. It does not inherit its parent's model.
- **Plan approval.** Codex ends the turn with the plan instead of asking.
  Orbital shows the same plan card and starts the next turn when it is approved.
- **Questions.** Codex asks on its own only in plan mode, and without a choice
  of several answers. Orbital's MCP server therefore offers a question tool that
  works in every mode and shows the same card. How long Codex waits for such a
  call has to be tried first.
- **Titles and other helper queries** run on Codex, in a thread that is not
  kept. The content never goes to Claude
  ([[helper-queries-run-under-the-sessions-account]]).
- **A generated image** is an item in the transcript and in the session's media.
- **Terminal sessions** are shown, not driven, as Claude's are. They are read
  from Codex's own list and files
  ([[codex-terminal-sessions-are-watched-by-their-files]]).

### What stays missing

- Editing a tool's input while approving it: Codex takes only yes or no.
- A reason sent along with a refusal; it goes as the next message instead.
- A session id chosen by Orbital: hidden from the user by the second id column.
- Forking onto another device: it means moving Codex's own files, by a call Codex
  marks unstable. Handing over by a written summary works.

The look of the provider choice, and of a planet of another provider, comes from
the visual design before the UI is built.

## Scope

- **Who for:** people who run several coding agents. Following several sessions
  at once is what Orbital is for; the vendor behind one is secondary.
- **Where it lives:** Experimental until a provider is finished, then Labs.
  Steps 1 and 2 have no switch, since nothing visible changes.
- **After updating:** nothing changes for someone who uses only Claude.
- **Settings:** the switch, the path to `codex` when it is not found, and Codex
  profiles beside Claude's.
- **`why-orbital.md`** says Orbital replaces the Claude Code CLI and lacks
  nothing it can do. That promise stays for Claude. Another provider's session
  offers what its agent offers, and what is missing is not drawn.

## Phone

Steps 1 and 2 need nothing on the phone but reading the action when it is there.
In step 3 the phone does what the Mac does with a Codex session, starting one
included, gated in `MAC_FEATURES`.

OpenAI's terms do not stand in the way of the relay as it is. They exclude
"commercial or hosted services" from the Codex login. Here Codex and its login
stay on the user's own computer, the user runs the relay, and it passes only
encrypted frames. This is a reading of the terms, not OpenAI's answer. A paid
relay ([[a-paid-slothworks-relay-with-push]]) would be a different case: ask
OpenAI before offering one.

## Platforms

The driver runs where the server runs: macOS, Linux, and WSL on Windows. Codex
must be installed on that side, so on Windows inside WSL.

## Risks

1. **A turn end read wrongly.** Recordings 1, 7, 8 and 9 exist for this.
2. **Vendors change their interfaces.** Codex says its own may change without
   notice. Each driver has a lowest supported version and says so when an older
   one is found, and gets recordings of its own.
3. **Mixed versions** in a group: covered by the server refusing.

## Left to the builder

File layout inside a driver, the exact event names, the recording format, and
how the split is cut into commits.
