---
id: 2026-12-29-codex-control-design
title: "Codex, part two: control"
type: spec
status: done
domain: sessions
related:
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-more-than-one-ai-provider-design
  - 2026-12-29-codex-history-and-account-design
  - a-permission-mode-is-the-providers-own-word
  - a-subagents-question-is-refused-not-relayed
  - 2026-10-08-kept-shells-design
  - ai-provider-compatibility
tags:
  - sessions
  - server
  - codex
---
# Codex, part two: control

Part 3b of [[2026-12-29-more-than-one-ai-provider-design]], on top of
[[2026-12-29-codex-a-working-session-design]]. Everything here is inside the Codex
driver: the cards, moons and task list are the ones Claude's sessions have.

## What the user gets

A Codex session whose permission mode can be changed while it runs; plan mode with
the plan card; the question card; the commands it left running, with their output
and a stop; its subagents as moons with their own transcripts; compaction, asked for
and automatic; and a quiet row when a hook runs long, objects, or Codex warns.

## What was tried

Codex 0.180.0 through `codex app-server`, with the made-up model of part one.

| tried | result |
|---|---|
| another mode with `turn/start` or `thread/settings/update` | holds from the next turn; the running one keeps its sandbox |
| plan mode (`collaborationMode`) | only instructions to the model, no sandbox of its own; the plan is an item, then the turn ends |
| `request_user_input` | in plan mode alone; asks the client, but leaves no item, live or in the history |
| an MCP call nobody answers | given up after 300 s; with `tool_timeout_sec` set to a week, a call given directly got its answer after 95 minutes. Longer was not tried |
| the same through `exec`, the only way current models call tools | `exec` returns after half a minute and the model keeps asking whether it is done, a request each time |
| the same with the server's tools given to the model directly | waits without a word (`features.code_mode.direct_only_tool_namespaces`) |
| a command that outlives its turn | its item stays open, output keeps coming under the old turn, its end starts no turn |
| Codex's reviewer (`approvalsReviewer: auto_review`) | asks a model about each approval; a no goes back to the model as a refusal with its reason, and the user is not asked |
| an approval for a command | says that it wants out of the sandbox and why; the network is named only for the network Codex manages itself |
| an approval for a change of files | says neither files nor a reason; the files are those of the item |
| `turn/interrupt` | leaves commands running, one the turn was waiting for too |
| the end of the process | takes every command with it |
| subagents | each is a thread of its own in the same process; its turns, items and approvals come under that thread |
| the main turn's end or interrupt | leaves subagents running; their end starts no turn of the main thread |
| `thread/compact/start` | a turn of its own that takes no message; an automatic one is an item inside the turn; neither says a size |
| hooks | reported with what they said; one the user never trusted does not run, silently |
| a method Codex does not know | refused with the list of those it does, so it can be asked without effect |

## How it works

### Permission mode

The list is that of Codex's own menu, then Plan:

| mode | without asking | asks | in Codex |
|---|---|---|---|
| **Ask for approval** (the default) | works in the folder | outside it | `:workspace`, reviewed by the user |
| **Approve for me** | the same | a reviewer agent of Codex's answers most | `:workspace`, `auto_review` |
| **Full access** | everything, no sandbox | never | `:danger-full-access`, `never` |
| **Plan** | reads, and plans | before anything more | `:read-only`, plan mode |

Codex's read-only sandbox is not offered: it changes nothing until asked about, which
is what Plan is for. A session stored with it still starts in it. The user's own
profiles are not offered either, since Orbital could not say what one allows. A mode is
left out where the installed Codex has not switched its feature on (`guardian_approval`)
or the computer's administrator does not allow it (`configRequirements/read`). Who
reviews is said with every change, so a setting in the user's `config.toml` cannot turn
one mode into another.

Each mode carries what a picker needs: name, one sentence on what happens without
asking, one on what it asks for, whether it never asks, and its family.

What the reviewer refuses leaves a quiet row with its reason, live only: Codex keeps
none in the history, where the call reads as declined. What it allows leaves none.

**A session started from another provider's** gets Ask for approval where its parent
may change things unasked. It gets Plan where the parent may change nothing or asks
before each change, and where the parent's mode is not known (`childMode`). It is never
freer than that, not even under a parent that never asks.

A change is remembered and goes with the next `turn/start`, the profile, the approval
policy and the reviewer together. Made during a turn, it leaves a quiet row: from the next
turn, and what the running one keeps until then.

### Plan mode

Codex has two settings, a sandbox and a way of working. Orbital shows one list, so
**Plan** stands after the sandboxes: Codex's plan mode in its read-only sandbox,
asking before anything more. Codex's own plan mode would leave the sandbox as it was,
and a plan that can write is not what the card promises. It is listed only where
Codex offers both (adr [[codex-plan-mode-is-a-mode-of-its-own]]).

A finished plan is put on the plan card and the turn is held open for the answer:

- approved, the session goes on in Ask for approval, and the next turn begins with the words
  Codex's own client uses, shown as the message they are;
- refused with words, they are the next message, still in plan mode;
- refused without, or interrupted, the turn is over.

Codex keeps no answer. While its process lives the driver knows it; after that a plan reads approved when those words follow it,
and otherwise as kept planning.

### Approvals

Codex asks only when something would leave its sandbox, so the card's question is what
crosses it. The decision carries that as facts, `crossing`, and the client finds the
words: `kind` (`network`, `outsideFolder`, `other`), the session's `folder`, the `host`
where Codex names one, the `files` of a change with the lines each gains and loses and
whether it is outside, and Codex's own `reason`, which can be missing. A command that
only says it wants out is `other`: that it is after the network stands at best in its
reason. A call of an MCP tool has no `crossing`, since no sandbox is about it.

### Questions

`request_user_input` becomes the question card. A chosen option goes back as its
label, anything typed as the user's note, as Codex's own client does. A secret is
never asked for: the card's answer is kept in the transcript.

Everywhere else the model has **`ask_user`**, a tool of Orbital's on the session's MCP
server: up to four questions, one or more answers each, the same card. Orbital's
tools are given to the model directly and their time limit is a week, so the answer
can take as long as the person does. A subagent's question is refused with the words
a Claude subagent gets (adr [[codex-asks-through-a-tool-of-orbitals]]).

Approvals, questions and plans wait in one line: the Runner parks one at a time.

### Commands that outlive their turn

At the end of a turn, the driver asks Codex what still runs
(`thread/backgroundTerminals/list`) and lists it as **kept** shells: nothing waits for
them, so the session asks for the user, but is not put to sleep, which would end them.
Only at the end: within a turn, the row already says that it runs. The output is
written to a file as it comes, for the output view, and stays there after the end.
Stop ends one command. Closing the session ends all of them, and they are marked
ended.

The files are under Orbital's data directory (`codex-output/<session>/`, for the user
alone), never in the system's temporary directory: Codex's workspace sandbox lets
commands write there, and Orbital writes outside that sandbox. A command could swap
the file for a link and have Orbital append its words to a file of the user's. Each
file is therefore also made new, never through a link, and written through the
descriptor that made it; the output view opens no link either, for any provider. The
files go when their session is deleted and when the server starts. In full access, or
where the session's folder contains the data directory, commands can write there too.
Orbital's own writes still cannot be led elsewhere, but the sandbox protects nothing
else of Orbital's then.

Codex and its commands get none of Claude's environment (`ANTHROPIC_*`, `CLAUDE*`),
however Claude is billed: a key there would be one more thing a command could send away.

### Subagents

Every thread is read by the same reader; one that is not the session's own is a
subagent. It is known from the item that starts it: a moon named as the model named
it, its rows and text in its own transcript, `working` while its turn runs, and again
when it is given another. Its approvals are the session's cards. What comes from a
thread before the item that names it is held until then. The main turn's end reads
only the main thread. Stop interrupts the subagent's turn.

### Compaction

`/compact` runs Codex's own. A message meanwhile waits for its end. The sizes are the
last reading of the context before it and the first after. Words after `/compact` are
Claude's; Codex takes none, and a row says they were left out.

### Hooks and notices

A hook that runs longer than Claude's would before it is shown gets the same live
row, without Cancel, which Codex has no way for. One that blocks, fails, stops or
warns leaves a row with its words. Codex's warnings, a deprecated setting and a model
it swapped for another are rows too, each once in a session.

### Capabilities

`setMode` and `stopTask` always; `compact` and the Plan mode when the installed Codex
has them, asked together with its modes. A Codex without one loses that one alone: a
refused list of commands is no commands, a refused stop is a stop that did not happen.

## What is missing

- **Once the process has ended:** the questions of `request_user_input` and their answers, the
  sizes of a compaction, and why a plan was refused; Codex records none of them. The
  questions of `ask_user` are kept.
- **A subagent's task.** Codex hands it over encrypted; its transcript begins with
  what the subagent does.
- **A plan as it is written.** It appears whole.
- **Questions Codex does not wait for** (`request_user_input_async`): plain text, and
  the reply is the next message.
- **Hooks that are not trusted.** Codex says nothing of them.
- A user's own `direct_only_tool_namespaces` is replaced in Orbital's sessions.

## Scope

- **Who for:** people who run Codex beside Claude Code, as in part one.
- **Where it lives:** Experimental, off, behind the same switch.
- **After updating:** nothing until it is turned on. Claude's sessions do not change.
- **Can be set:** nothing new; the mode is chosen where every session's is.

## Phone

Built for the phone too, by the same cards, moons and task list, which go by what the
session can do. Nothing new crosses the relay, so an older Mac needs no gate.

## Tests

A recorded scenario for each part, played through the driver and the Runner, and unit
tests for what cannot be recorded: orders, faults, and answers that come too late
(runbook [[record-codex-sessions-for-the-tests]]).
