---
id: 2026-12-29-codex-history-and-account-design
title: "Codex, parts three and four: history and account"
type: spec
status: done
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-codex-control-design
  - 2026-12-29-more-than-one-ai-provider-design
  - codex-usage-is-read-from-its-thread-files
  - orbitals-own-questions-go-to-the-sessions-provider
  - codex-terminal-sessions-are-watched-by-their-files
  - codex-is-asked-for-its-own-history
  - a-codex-home-is-a-profile-beside-claudes
  - a-terminal-session-of-another-provider-keeps-its-providers-id
  - another-providers-cost-is-stored-as-its-driver-counted-it
  - ai-provider-compatibility
  - try-codex-sessions-before-a-release
tags:
  - sessions
  - server
  - codex
  - account
---
# Codex, parts three and four: history and account

Parts 3c and 3d of [[2026-12-29-more-than-one-ai-provider-design]], on top of
[[2026-12-29-codex-control-design]]. All of it is built; what was left out on purpose is
under Left out.

## What the user gets

- A Codex conversation forked, and taken back to a message.
- Titles, handoffs, narration and the harness's reviewers for Codex sessions, written
  by Codex.
- Tokens per turn and model in the stats, with an estimated price.
- Codex sessions of a terminal on the map, to read, and to take over once closed.
- Login to Codex from Orbital, a login for each profile, the plan's limits, and
  sessions that go on by themselves after one.
- MCP servers of a session, Codex's skills in the `/` list, and how full the context is.

## What was tried

Codex 0.180.0 through `codex app-server` with the made-up model, and for the account a
made-up backend that Codex can be pointed at. **No real account was used.**

| tried | result |
|---|---|
| `thread/fork` whole, and at a turn | works, also of a thread open elsewhere |
| `thread/revert` | takes back whole turns, in the same thread; files stay |
| usage over the API | tells of a running thread only; the thread's file has it for all |
| an ephemeral thread | written nowhere and in no list; tools have to be switched off one by one |
| a second program writing to a thread | refused while the first has it: "already has an active writer" |
| a thread closed in the terminal's own window | kept open by its background server for about a minute |
| `codex exec` that was killed | leaves its lock file, which nobody holds |
| login in the browser, by device code, cancel, another account, logout | works against the made-up backend |
| a login that cannot be renewed, during a turn | the turn fails as `unauthorized`; after a new login the same process goes on |
| a used up plan | the turn fails as `usageLimitExceeded`; the windows say when they begin anew |
| MCP servers of a thread | status, tools, login, reload of all, on and off in `config.toml` |
| a picture being made | neither prompt nor size until it is over |

## How it works

### Fork and rewind

Codex cuts between turns, so a place is a turn and not a message. Only the message
that began a turn can be picked; one written into a running turn cannot, and neither
can the first of the conversation. `history.rewindPlace` finds the place and gives back
the words to put in the message box. Files are not restored, as for Claude.

### Orbital's own questions

`helperQuery` asks the session's provider in a process and a thread of its own that
nothing remembers (adr [[orbitals-own-questions-go-to-the-sessions-provider]]). It
runs in the read-only sandbox, never asks, and has no tools, no MCP servers, no hooks
and no instructions of the project. With `looksAround` it may run commands that change
nothing and reach no network, for a reviewer that has to see the files. `copyOf` asks a
copy of the conversation. `small` takes the cheapest model in Codex's list that has a
known price, at low effort.

### Usage and price

Each answer of a model is one entry with its turn, model and tokens: input, read from
the cache, written to it, output, and how much of the output was reasoning. Entries say
whether the session, a subagent or Codex's reviewer used them. They are read from the
thread's file, live and later alike, so both give the same numbers
(adr [[codex-usage-is-read-from-its-thread-files]]).

The price is an **estimate**: tokens times OpenAI's public price list for its API,
standard tier. The table, its source and the day it was read are in `prices.ts`. A
request with a long input is billed whole at the list's higher rates. A model that is not in the
table has no price, whatever its name resembles. Writing to the cache is counted only
where Codex reports it. **Pictures are left out**: they have prices of their own, and
Codex does not report their tokens.

### Terminal sessions

`terminalSessions` lists the threads other programs started, and says of each whether
it works, is open, or is closed; `watch` tells when that changes. It goes by Codex's
files (adr [[codex-terminal-sessions-are-watched-by-their-files]]). They are read as any
other and never driven.

Taking one over is resuming its thread. Codex's own lock keeps two programs from
writing to it: while another has it, the session does not start and says to close it
there first. A copy can be started right away.

### Search

Orbital searches what it knows of a session, not the text of conversations, so it needs
nothing of the driver.

### Login

Codex logs in, keeps its tokens and renews them. Orbital starts it, opens the page and
hears whose account it is: e-mail and plan. It never reads Codex's `auth.json`, and no
answer holds a token.

- **In the browser** on the computer Codex runs on. The page's address comes with it, so
  that it can be opened again.
- **With a code**, for a phone or another device: an address and a code to type there.

One login runs per Codex directory; a new one cancels the last. A login nobody finishes
is given up. Switching the account is a login over the old one.

A login that is lost in a turn ends the turn with the event Claude's has, and the
history shows the same notice. A session that runs on the old account keeps it until
its process starts anew.

### Profiles

A row of `claude_dirs` with provider `codex` is a `CODEX_HOME`. Each has its own
reader, account, limits, models, usage and terminal sessions. The list of permission
modes is the default profile's.

### Limits

The windows are the plan's own, with Codex's lengths and reset times. The five-hour and
weekly ones have the names the rest of Orbital knows; others go by their label. An
account without a plan has no windows and says so (`tracked: false`).

Of Codex's errors, only `usageLimitExceeded` is a limit the session waits for. Its reset
is that of the used up window that ends last. The spending
limits (`…SpendLimitExceeded`, `sessionBudgetExceeded`) come with no time to wait for, and
`rateLimitExceeded` is about requests and not the plan: they end the turn as errors with
Codex's words.

### MCP servers, commands and context

The servers of the session, with their state, login, reload, on and off. **Switching one
off changes the profile's Codex settings**, for all its sessions and terminals, since
Codex has no such switch for one session. Adding, editing and removing is not offered:
those write Claude's configuration (`mcpConfig` is false, and the server refuses them).

The `/` list has Codex's skills; `/compact` is Orbital's to offer, by capability. A skill is called by its name; Codex gets
its instructions, and the message stays as it was written. The context is how much of the
window is used.

## Missing in Codex

- **Pictures:** the prompt and size while one is being made, the reason of a failure
  (it goes to the model alone), and the tokens they take.
- **Context:** what fills it. Only the total and the window are known.
- **MCP:** reconnecting one server; all are reloaded. Switching one off for one session.
- **Custom prompts** of the terminal in the `/` list.
- **Files** on a rewind. A place inside a turn.
- **A fork onto another device:** Codex can resume a thread from a file at a given path, but
  marks that unstable. Not used; a written handoff works. A provider says so by lacking
  `forkElsewhere`: the dialog has other devices inert with the reason, the server refuses.
- **A terminal session that waits for an approval** reads as working.

## Not tried

- Anything with a real account: login, plan names, limits as they really come, and
  pictures refused for a limit (their `picture.limit` is built from the types).
- Whether a terminal session is open, on Linux: only the parser of `/proc/locks` is
  tested. Nothing of this was run on Windows with WSL.

What to try by hand, and how: [[try-codex-sessions-before-a-release]].

## Wiring

How the parts above reach the routes and services.

- **Rewind:** the place is `rewindPlace().at`, a turn; the Runner's `forkUuid` is
  `at`, and `dropsTurn` is `at` when the place is `newest`. While a pick is not sent, every
  page is asked with `until`. Codex keeps nothing of what a rewind dropped, so the divider
  stands where the conversation went on, by its time, with the count Orbital wrote down.
  The guard `dropsTurn` can refuse the send, and all of it is then back.
- **Fork from a message**, for Claude's sessions too: `before`, the uuid of a
  `rewindable` message, in `POST /api/sessions/:id/fork`. Only on the same device, since a
  whole transcript goes to another one.
- **Helper questions:** a session's row decides who is asked: one of
  another provider goes to its driver or nowhere. The model a harness names for its
  reviewer, the one a template is drafted on and the one that narrates are Claude's words,
  so Codex answers those on the session's model or on its default. The check for duplicate
  issues and a template about no session are asked of Claude.
- **Stats:** [[another-providers-cost-is-stored-as-its-driver-counted-it]]. The list of the
  session's messages is put together when it is opened, from the conversation and the
  usage: an answer's cost goes to the message whose turn it was, a subagent's to the call
  that started it. What was taken back by a rewind was still paid for, and is counted
  beside the messages.
- **The model of an answer** is the one the usage names for its turn, and where there is no
  usage the one the turn was started on, which the thread's file says too.
- **Terminal sessions:** [[a-terminal-session-of-another-provider-keeps-its-providers-id]].
  Followed only while the experiment is on. One `codex exec` ran is history, never live.
  One that Orbital started and somebody went on with elsewhere is the same session, read-only
  for as long as it is open there.
- **Profiles:** [[a-codex-home-is-a-profile-beside-claudes]]. The first one is made when the
  experiment is switched on, from `CODEX_HOME` or `~/.codex`.
- **Login:** after one, Orbital checks Codex again and reads the limits, and sessions that
  waited for it go on.
- **Limits:** one reading per account, as for Claude, so two profiles on one account share it.

### Profiles and login over the API

`GET /api/claude-dirs` lists every profile with its `provider`, `isDefault` (one for each
provider) and `account` (the e-mail; null until it was read, when logged out, or without one). `POST` takes
`provider`; `PATCH` takes `name`, `path` and `isDefault: true`. Those of a provider that is
switched off are not listed. `GET /api/sessions/defaults` has `defaultProfiles` and
`lastProfiles` by provider. A launch takes `claudeDirId`; one that is not of the session's
provider gives way to that provider's default. A default is always a profile of its own
provider: `PATCH /api/settings` answers 400 `unknown_claude_dir` for another's.

A login has Claude's routes and topic (`claude-dir-logins`). Its kind is `claude`, which
means the profile's own login.

| where | the run has |
|---|---|
| in the browser of this computer | `url`: the page, to open and to open again |
| `elsewhere: true`, or asked from another device | `userCode` to type in at `manualUrl`; nothing is pasted back |

`state` is `running`, `succeeded` or `failed` with a `message`. `account.needed` is false for
a Codex set up with a provider of its own, which has nothing to log in to.
`POST …/login/code` answers 409 `no_code`. `POST /api/claude-dirs/:id/logout` answers 502
`logout_failed` with Codex's words, and 422 `not_supported` for a profile of Claude's.

| who | may not |
|---|---|
| an agent's tools | log in or out, add, change or remove a profile of Codex, here or on another device of the group (403 `not_for_a_session`); choose the default one (`default_profile_codex` is refused in `update_settings`) |
| another device, the phone included | log out; add a Codex profile or change its path (403 `not_allowed`) |

`GET /api/limits` has a row per profile, with `provider`. `tracked: false` is an account with
no windows.

`POST /api/sessions/:id/take-over` answers 409 `still_open` with a sentence while another
program has the session.

## Left out

The API has both, and no screen offers them, because Claude's sessions and profiles have
no such control either:

- **Logging out.** Switch account logs in over the old one; `codex logout` does the rest.
- **A fork from a message.** Fork copies the whole conversation. To go back to a message,
  there is Rewind.

## Scope

- **Who for:** people who run Codex beside Claude Code, as in the parts before.
- **Where it lives:** Experimental, off, behind the same switch.
- **After updating:** nothing until it is turned on. Claude's sessions do not change.
- **Can be set:** a profile per Codex account.

## Phone

Built for the phone too: fork, handoff, limits and terminal sessions come in the
shapes the phone has for Claude's. **Rewind, the MCP servers and a session's stats stay on
the desktop**, as they do for Claude: the phone has no screen for them. Rewind needs a way
to pick a message by touch, and stopping the turn and writing again covers most of what it
is for away from the desk. The phone's composer says to do both on the computer.

Login from the phone is by code, since the browser page answers to the computer Codex
runs on. The phone may log in where it may for Claude. Logging out is left to the device
itself: a phone could log in again only with a code. It is not on the allowlist. An older Mac sends no profile of Codex, so the gate that hides Codex
there (`MAC_FEATURES`, `providers`) is enough.

## Tests

A recorded scenario for each part, played through the driver and the Runner; unit tests
for usage, prices, limits, login and the state of a terminal session. The routes are tested
with a made-up provider (`server/test/providerProfiles.test.ts`), and all of it once with the
real `codex`, a second program in its directory and the made-up account
(`server/test/codex/endToEnd.ts`, run by hand). The made-up account
is in `server/test/codex/account.ts` (runbook [[record-codex-sessions-for-the-tests]]).
