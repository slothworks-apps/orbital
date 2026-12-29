---
id: 2026-12-29-codex-a-working-session-design
title: "Codex, part one: a working session"
type: spec
status: done
domain: sessions
related:
  - 2026-12-29-more-than-one-ai-provider-design
  - a-provider-is-a-driver-under-one-runner
  - ai-provider-compatibility
  - codex-is-asked-for-its-own-history
  - a-conversation-without-a-file-is-asked-of-its-provider
  - a-member-is-asked-for-its-providers-before-a-launch
  - a-message-from-another-session-is-known-by-orbitals-own-record
  - switching-a-provider-off-hides-its-sessions
  - an-older-client-gets-the-name-and-the-state
  - record-codex-sessions-for-the-tests
  - try-codex-sessions-before-a-release
tags:
  - sessions
  - server
  - codex
---
# Codex, part one: a working session

Part 3a of [[2026-12-29-more-than-one-ai-provider-design]], which fixes the why,
the order and what stays missing. This one says how the first part is built.

## What the user gets

With the Experimental switch on and `codex` installed and logged in: start a
session on Codex, follow it, write to it, interrupt it, answer its approvals, see
its changes as diffs, give it images and see those it makes, choose its model and
effort, read how full its context is, close it and continue it later. It has
Orbital's own tools, so it can start a Claude session and be started by one.

Not in this part: changing the permission mode of a running session, plan mode,
questions, background tasks, subagents ([[2026-12-29-codex-control-design]]); fork,
rewind, stats, terminal sessions, login from Orbital, profiles, limits, MCP servers,
skills ([[2026-12-29-codex-history-and-account-design]]). Their controls are hidden by
capability.

## What was tried

Codex 0.180.0 was driven through `codex app-server` with a made-up model behind
it: Codex accepts a model provider at any address, so everything but the model's
own judgement runs without an account.

| tried | result |
|---|---|
| stream, second turn, resume in a new process | works; the resumed thread holds all complete items |
| message into a running turn (`turn/steer`) | same turn, one end; the answer being written is cut off |
| interrupt | the turn ends as `interrupted`; the half-written answer is **not stored** |
| approval of a command and of a file change | asks, and honours yes and no |
| file change | one item with several files, each with a ready diff |
| model and effort with a turn | applies from that turn on |
| Orbital's tools over HTTP on `127.0.0.1` | works; **each call asks for approval** |
| token for them in an environment variable | **visible to every command Codex runs** |
| token in a header, given over stdio | not in the environment, not in Codex's files |
| another process reading a running thread | can, but calls the running turn `interrupted` |
| closing stdin | the process ends at once |

Building the driver showed more. All but the last three rows are in the recordings:

| found | so |
|---|---|
| a command's approval offers no "for this session"; a file change and an MCP call take it | the card offers it by the ask (`offersSession`) |
| several approvals arrive at once | the driver puts them to the user one after another |
| an MCP call is approved through an elicitation that names no item | it is matched to the running call by server, tool and arguments |
| a new or deleted file comes as its whole content, a moved one with a note under its diff | the driver makes a proper diff of both |
| a message into a turn cuts the answer being written, and it is not kept either | marked as cut off, like after an interrupt |
| a refused command lets the turn go on only with `decline`, which Codex does not list; `cancel` ends it | a user's no is `decline` |
| a command running when its turn is interrupted is not in the history | its row goes when the conversation is read again |
| a thread that never ran a turn cannot be resumed | the driver starts a new one and tells its new id |
| a stdio server named `orbital` in the user's own configuration stops the thread from starting | Orbital's server has a name of its own there, `io_slothworks_orbital` |
| an MCP call carries its item's id and its thread's, and a subagent has a thread of its own | the tools only the main loop may use refuse a subagent |

Not tried, for want of an account: login, real limits, a generated image, how the
models behave.

## Approaches

**The process.** One `codex app-server` per running session, as with Claude
(chosen): stopping, killing and a crash concern one session. One shared process
would start faster, but a crash or an update would take every session with it.

**The history.** Asked of Codex through `thread/turns/list` (chosen;
[[codex-is-asked-for-its-own-history]]). Reading its files would copy a second
undocumented format, which has already changed to a database beside the files. A
copy of our own would drift from what Codex remembers.

**Orbital's tools.** An MCP server (chosen). Codex can also call tools back over
stdio (`dynamicTools`), without a port or a token, but takes them only when a
thread starts, not when it is resumed, and Antigravity and Grok could not use it.

## How it works

### The driver

`server/src/providers/codex/`: the process and its JSON-RPC, the translation of
items into rows and events, approvals, models. It implements `ProviderDriver` and
nothing in the runner names Codex.

- **Finding it:** `codex` on the login shell's `PATH`, or a path from Settings.
  Below the lowest version the driver was tried with, a session does not start and
  says which version it needs.
- **Ids:** Orbital's id stays the session's; Codex's thread id goes to
  `provider_session_id`, written as soon as the thread exists.
- **Unknown messages** from a newer Codex are skipped. An unknown *request* is
  refused, so Codex never waits for an answer nobody will give.
- **A turn ends** with `turn/completed` and nothing else. If the process dies,
  the session says so and is continued by the next message.

### Rows and actions

| Codex | Orbital |
|---|---|
| `agentMessage`, `reasoning` | answer, thinking |
| `commandExecution` | `shell`, with output, exit code and duration |
| `fileChange` | one `edit` per file; a deleted and a moved file are new |
| `webSearch` | `web` |
| `mcpToolCall` | `mcp` |
| `imageView` | `read` |
| `imageGeneration` | `image`, shown in the transcript and in the media |
| anything else | a plain row with its type |

`fileEditOf` learns a ready diff beside before-and-after texts. A half-written
answer stays on screen, marked as cut off, until the session is opened again;
then it is gone, because Codex did not keep it.

### History

A running session is read from its own process, since any other calls its turn
interrupted. Others are read by one shared process per Codex directory, started
when needed and ended after a while of rest. It never starts a turn. Pages come
from `thread/turns/list`.

### Approvals and modes

A mode is chosen when the session starts, under Codex's own names. Which there are is
in [[2026-12-29-codex-control-design]]; in the default one Codex works in the folder and
asks before it leaves it. Orbital stores
a mode as the provider's own word, so the column and the type stop being Claude's
four.

An approval is the card there is today. Yes, no, and "yes for this session" where
Codex offers it. Editing the command is not offered, and a reason typed with a
refusal goes as the next message.

### Orbital's tools

An MCP server on Orbital's own port, `127.0.0.1` only, under a path of its own. A
random token per run of a session, handed over stdio in a header, never in the
environment or on a command line; it dies with the process. It opens the tools of
that one session and no other route. The phone's allowlist does not include it.

The handlers are those Claude's sessions use, given a plain definition in place of
the SDK's. Codex asks before each call; Orbital answers yes by itself only for its
own server, recognised by the token's session and not by its name alone. What asks
the user today still asks.

`spawn_session` gets `provider`. A child on another provider starts in that
provider's usual mode, or in its planning one under a parent that may change nothing,
asks before each change, or runs in a mode Orbital does not know. It does not inherit
the model.

### Models and context

Models and their efforts come from `model/list`. Context use is the last request's
tokens against the window Codex reports. The cost is an estimate
([[2026-12-29-codex-history-and-account-design]]).

## The API, for the UI

Types: `shared/src/providers.ts`. A client hides a control by `capabilities`, never
by the provider's name.

### `GET /api/providers`

`{ providers: ApiProvider[] }`, Claude first. `?refresh=1` asks again whatever is
known; use it when Settings or New session opens.

| `status` | means |
|---|---|
| `ready` | sessions can be started |
| `off` | the Experimental switch is off; nothing was looked for |
| `not_found`, `too_old`, `not_logged_in`, `failed` | why not; `message` is a sentence for the user |
| `checking` | still being asked; ask again in a moment |

`message` is null where there is nothing to say. `models` have `id`, `name`,
`description`, `isDefault`, `efforts` (`id`, `description`), `defaultEffort`,
`takesImages` and `contextWindow`; null for Claude, whose models go by the profile
(`GET /api/models`). Codex does not list a context window, so it is null until a session
has run on the model.
`modes` have `list`, `default` and `mostCareful`; each in the list has `id`, `name`,
`description` (what happens without asking), `asksFor` (null where there is nothing to
add), `neverAsks`, `family` (`action`, `sandbox`, `plan`) and `reviewed` (true where an
agent answers the requests instead of the user).

`program` is the Codex that was found, `path` and `version`, also when it is too old or
failed; null when none was found. `version` is null where it did not get to say.
`lowestVersion` is the one Orbital needs, whatever the status.

Settings: `codex_enabled` (`'true'` is on; shared by the group) and
`codex_executable_path` (this device's; empty takes the one on the `PATH`).
Switching off hides Codex sessions everywhere and leaves them running; on again,
each comes back as an `upsert` ([[switching-a-provider-off-hides-its-sessions]]).

### `POST /api/sessions`

Beside what it takes today: `provider` (absent: Claude), `effort`, and
`permissionMode` in that provider's words. The answers about `.mcp.json` are Claude's; for
others they are ignored. A profile is one of the provider's, else its default
([[2026-12-29-codex-history-and-account-design]]).

| answer | when |
|---|---|
| 422 `provider_unavailable` + `message` | off, missing, too old, not logged in, unknown; also from another device that cannot |
| 400 `unknown_model`, `invalid_effort` + `message` | not one of the provider's; the sentence lists what there is |
| 400 `invalid_provider`, `invalid_effort` | not a string |
| 422 `unsupported_by_provider` + `message` | a progress list, where `progressList` is missing |

### A session

`provider`, `providerName`, `capabilities` and `effort` (null where nobody chose one, and for
Claude). `claudeDirId` is the profile's; 0, only a fallback, for a session without one: show none.

- A failed call whose words are Orbital's, because Codex gave none, has
  `saidBy: 'orbital'` on its result. Such a text is not quoted as Codex's.
- `POST …/model` takes `effort` beside `model`. Without it the session keeps its
  own while the new model has it, else it gets the model's default.
- `GET …/messages` pages as before: `limit`, and `before` with the id of the oldest
  row held. 503 `history_unavailable` + `message` when the provider cannot be asked:
  show the sentence, not an empty conversation.
- A row with `cutOff` is an answer that was cut off; it is gone after a reload.
- `pendingDecision.crossing`: what of the ask lies outside the agent's sandbox
  (`shared/src/crossing.ts`), as facts without a sentence. Absent for Claude, and for an
  MCP call.
- `pendingDecision.offersSession`: the card offers "for this session", sent as
  `forSession: true` with `approved: true` to `POST …/decision/:id`. Sent where it
  was not offered, it is a plain yes. A refusal's `message` reaches a Codex session
  as the next message.

`GET /api/projects` has `last` beside `lastModel`: `{ provider, model, effort }` of the
newest session there. `lastModel` stays the last one of Claude's, for clients that
know no other. `lastUsed` has the last `{ model, effort, permissionMode }` of each
provider by its id, for New session to preselect; a provider without a session there
is missing.

### Stats

`GET /api/stats/sessions/:id`: `cost` has, beside `known`, `estimated`, `partial` (an
answer has no price, so `total` is the least it can be) and `split` (false: only the
totals are known, not input, cache and output apart). `messages` is there for Codex too
([[2026-12-29-codex-history-and-account-design]]).

`GET /api/stats/overview` takes `provider` too. `totals` have `costEstimated` in USD and
`unpricedSessions`, those whose cost is unknown or known only in part. `byProvider` has
`provider`, `name`, `sessionCount`, `tokens`, `cost` (null where nothing is known, never
0), `costEstimated` and `unpricedSessions`, the provider with the most sessions first. The
provider filter does not apply to it, so it also says what there is to filter by.
How the cost is kept: [[another-providers-cost-is-stored-as-its-driver-counted-it]].

### Messages between sessions

A user message another session wrote has `fromSession`
(`shared/src/sessionMessages.ts`): `id`, `title`, `provider`, `providerName`, `tag`
(`{ name, hue }` or null) and `machine` (`{ id, name }`) when the sender runs on
another device than the conversation. It is there on a row that comes live, on a
queued one, and in the history, for every provider
([[a-message-from-another-session-is-known-by-orbitals-own-record]]).

The call that sends one has the action `sessionMessage`: `does` (`send` or `start`),
`target` (the session's id, for `send`) and `title` (the target's, where it is known).
The text is `sentMessageOf(action, input)`; the id of a started session is
`startedSessionOf(action, resultText)`.

### Who does not know the provider

- **A phone or device from before providers** gets the name, the state and one message
  to update; a write is refused with 422 `client_too_old`
  ([[an-older-client-gets-the-name-and-the-state]]).
- **This Orbital**, for a session from a newer device or left by a downgrade: the
  session is listed with its `providerName` and nothing in `capabilities`. What would
  ask something of its agent is refused with 422 `unsupported_by_provider`.
  `isKnownProvider(provider)` tells a client whether it can draw the conversation.

### `spawn_session`

`provider` and `effort` are offered to the model only while more than one provider
can be started. A child on the parent's provider inherits mode, model and effort; on
another one it starts on the default model and in that one's default mode, or in Plan
under a parent that may change nothing, asks before each change, or runs in a mode that
is not known. A profile of
one provider with the name of another is refused.

## What was decided on the way

- The switch goes with the group, the path stays on the device, and an agent cannot
  change the path.
- `not_logged_in` refuses a launch. Codex running on a provider of its own that needs
  no login is not refused.
- A model that is not in Codex's list is refused, since Codex would accept it and
  fail in the first turn.
- A progress list is a capability. Codex has a plan of its own, and its rows are not
  Claude's transcript, which the list is read from.
- A session is told of Orbital in words for its own agent: the tips about background
  shells are Claude's alone, and the one about questions names Codex's `ask_user`.
- What is undecided in a project's `.mcp.json` is Claude's question. Under a directory
  of another provider there is nothing to ask.
- A subagent's call of a tool that is only the main session's is refused by the
  server. Codex may ask the user about it first, so a card can come before the no.
- Editing a proposed change in the IDE before allowing it is not offered: Codex takes
  a yes or a no.

## Tests

- The same scenarios as Claude's recordings, played against the real `codex` with
  the made-up model and recorded. Nothing in them is private, so they can be
  published. CI replays them without having Codex.
- A script runs them against an installed `codex`, to see what a new version
  breaks before users do ([[record-codex-sessions-for-the-tests]]).
- Translation of items, a diff into an edit, the token's reach, refusal of an
  unknown request, a process that dies in a turn.
- The whole server over HTTP and WebSocket with the real `codex` and the made-up
  model: `server/test/codex/endToEnd.ts`, run by hand.
- Before release: one evening of real use with an account
  ([[try-codex-sessions-before-a-release]]).

## Scope

- **Who for:** people who run Codex beside Claude Code.
- **Where it lives:** Experimental, off. Turned off again, the sessions leave every
  screen, run on, and come back with the switch.
- **After updating:** nothing changes until it is turned on, but for one thing that is
  for Claude's sessions too: a message another session wrote says who wrote it.
- **Can be set:** the switch, the path to `codex`.

## Phone

Built for the phone too: following, writing, approving and starting a session. The
phone learns the providers and their modes from the Mac; an older Mac sends none,
and only Claude is offered (`MAC_FEATURES`, `providers`). A phone older than this
gets the name and state of a Codex session, and one message to update. `GET /api/providers` is
open to whoever may see sessions, since the modes of one that runs are read from it; the switch and the path are not the phone's.

## Design

Needed before the UI: choosing the provider in New session, a Codex planet, modes
under Codex's names, a generated image, an answer cut off, an unknown cost. The
server part does not wait for it.

## Order of work

1. The mode as the provider's word; tools in a plain definition; the MCP server.
2. The driver with history, and recordings.
3. The provider in the API, the launch and `spawn_session`.
4. The UI, on the Mac and on the phone, once the design exists.

## Risks

1. **Codex changes its interface.** The script above, the lowest version, and
   skipping what is unknown.
2. **The tool server is a new door on the computer.** One session, one token, own
   path; `review-security` goes over it.
3. **An unknown model is not tried here.** Real models may call tools in ways the
   made-up one does not.
