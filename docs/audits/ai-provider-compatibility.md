---
id: ai-provider-compatibility
title: "AI providers: what Codex, Antigravity and Grok Build can do beside Claude Code"
type: audit
status: done
domain: sessions
related:
  - why-orbital
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-codex-control-design
  - 2026-12-29-codex-history-and-account-design
  - feature-parity-with-the-claude-code-cli
  - try-codex-sessions-before-a-release
  - helper-queries-run-under-the-sessions-account
tags:
  - sessions
  - sdk
---
# AI providers: what Codex, Antigravity and Grok Build can do beside Claude Code

Question: can Orbital run sessions of OpenAI, Google and xAI beside Claude
Code, and what would such a session lack?

Read on 2026-12-29 from vendor docs, source, package types and changelogs.
**No agent was run and no login was made**, so wire behaviour is unproven.
Nothing about the design is decided here.

The Codex column was tried later the same day with the real `codex app-server`
0.180.0 and a made-up model on localhost, still without an account: every row
Orbital's driver uses ([[2026-12-29-codex-a-working-session-design]],
[[2026-12-29-codex-control-design]], [[2026-12-29-codex-history-and-account-design]]).
Login and limits were tried against a made-up backend only.
How a real model uses any of it is not known ([[try-codex-sessions-before-a-release]]).
Since then the Codex column says what Orbital's Codex sessions have; the columns of
Antigravity and Grok Build are still only read.

## Answer

The counterpart of the Claude Agent SDK is a vendor's coding agent, with its
own tools, sandbox, transcripts and login. A raw model API would leave the
whole agent for Orbital to build, and mostly loses the subscriptions.

| vendor | agent | how to drive it | version read |
|---|---|---|---|
| Anthropic | Claude Code | `@anthropic-ai/claude-agent-sdk`, as today | 0.3.351 |
| OpenAI | Codex | `codex app-server`, JSON-RPC over stdio | 0.180.0 |
| Google | Antigravity CLI (`agy`) | `agy acp --process-per-session`, ACP v1 | 1.6.5 |
| xAI | Grok Build (`grok`) | `grok agent stdio`, ACP plus `x.ai/*` extensions | 1.0.122 and 2.0.31 |

Gemini CLI is not the target: since 2026-06-18 it serves no consumer account
(free, AI Pro, AI Ultra). ACP is the Agent Client Protocol, an open protocol
between a coding agent and the window around it.

## Matrix

✅ full · 🟡 partial · ❌ none · ❓ unknown · 🧪 only behind the vendor's
experimental flag. The Claude column says what Orbital has or can reach through
the SDK. "Without it" is what Orbital would do for a provider that lacks it.

| | Claude | Codex | Antigravity | Grok Build | without it |
|---|---|---|---|---|---|
| **Lifecycle** | | | | | |
| Start in a folder | ✅ | ✅ | ✅ | ✅ | no provider |
| Send into a running turn | ✅ | ✅ `turn/steer` | ✅ | ✅ `x.ai/interject` | Orbital holds the queue |
| Resume after a restart | ✅ | ✅ | ✅ | ✅ | no provider: sessions sleep |
| Fork | ✅ at a message | ✅ at a turn; not onto another device | ✅ at a message | 🟡 whole session | hide; handoff remains |
| Rewind the conversation | ✅ | ✅ `thread/revert`, to a message that began a turn, but not the first | 🟡 as a fork, new id | ✅ | hide |
| Restore files on rewind | ✅ in the SDK, not used by Orbital | ❌ | ❌ | ❓ | as today |
| Interrupt | ✅ | ✅ | ✅ | ✅ | kill the process |
| Session id chosen by Orbital | ✅ | ❌ | ❌ | ✅ (2.x unconfirmed) | a second id column |
| **Output** | | | | | |
| Token streaming | ✅ | ✅ | ✅ | ✅ | whole messages |
| Tool calls with input and result | ✅ | ✅ | ✅ | ✅ | text only |
| Edits as diffs | ✅ | ✅ | ✅ | ✅ | raw rows |
| Reasoning | ✅ | ✅ | ✅ | ✅ | hide |
| Images in | ✅ | ✅ | ✅ | 🟡 parsed, not advertised | pass a path |
| Images it makes | ❌ | 🟡 shown once done; no prompt or size before | ❓ | ❓ | nothing |
| Other files in | ✅ by path | 🟡 by path | ✅ | 🟡 | pass a path |
| **Control** | | | | | |
| Approve or deny a tool call | ✅ | 🟡 asked only when it would leave the sandbox | ✅ | ✅ | unattended only |
| Edit the input while approving | ✅ | ❌ | ❌ | ❌ | hide |
| Permission modes, switched mid-session | ✅ | ✅ policy and sandbox, other words; from the next turn on | ✅ | 🟡 | fixed at launch |
| Plan mode with approval | ✅ | ✅ 🧪 the turn ends with the plan and Orbital asks; only instructions, so it needs the read-only sandbox | 🟡 approval over ACP ❓ | ✅ | hide |
| Multiple-choice questions | ✅ | ✅ 🧪 own ones in plan mode only, elsewhere through a tool of Orbital's | ✅ | ✅ | questions as text |
| Switch model mid-session | ✅ | ✅ | ✅ | ✅ | resume with another |
| Effort level | ✅ | ✅ | ✅ | ✅ | hide |
| Sandbox | ✅ | ✅ | ✅ | 🟡 off by default, fixed at launch | hide |
| **Extension** | | | | | |
| MCP servers, status and login | ✅ | 🟡 on and off for the whole profile, all reloaded at once; not added or edited from Orbital | 🟡 run, no status over ACP | ✅ | hide the dialog |
| Orbital's own tools | ✅ in process | ✅ local MCP, a token per run | 🟡 local MCP | 🟡 local MCP | no harness, notes, views |
| Hooks | ✅ | 🟡 commands, trusted first; reported while they run, cannot be cancelled | 🟡 commands | ✅ | nothing |
| Commands, skills, plugins | ✅ | 🟡 its skills and `/compact`; not the custom prompts of its terminal | ✅ | ✅ | empty list |
| Instruction file | `CLAUDE.md` | `AGENTS.md` | `AGENTS.md`, `GEMINI.md` | `AGENTS.md`, `CLAUDE.md` | – |
| Append to the system prompt | ✅ | ✅ | 🟡 undocumented | ✅ | first message |
| **Agents and context** | | | | | |
| Subagents, with activity | ✅ | ✅ threads of their own; the task given to one is encrypted | 🟡 text only from files on disk | ✅ | no moons |
| Lead a crew: refuse an edit before it runs, in every mode and for its subagents | ✅ | ❌ asks only at the edge of the sandbox, so an edit outside a territory would pass | ❓ | ❓ | leads no crew (`crew` capability) |
| Member of a crew: hold its writes to given paths, and take away its own ways to ask the user | ✅ | 🟡 by a sandbox profile of its own: whole folders and files, fixed for one process | ❓ | ❓ | not offered for a role (`crewMember` capability) |
| Background tasks, list and stop | ✅ | ✅ 🧪 their end starts no turn, and they die with the process | 🟡 stop all only | ✅ | may read as done early |
| Context usage | ✅ | 🟡 the total, not what fills it | ✅ | 🟡 | hide |
| Compaction, with events | ✅ | ✅ sizes only from the context readings around it | 🟡 event ❓ | ✅ | hide |
| **Data** | | | | | |
| Transcripts on disk | 🟡 undocumented | 🟡 undocumented; readable over the API | 🟡 undocumented | 🟡 undocumented | no history |
| Tokens / cost | ✅ | ✅ from its files / 🟡 estimate, without pictures | ✅ / 🟡 | ✅ / 🟡 may be missing | show unknown |
| Subscription limits | ✅ | ✅ with the Codex login only; a session waits for the reset and goes on | ✅ `agy usage --json` | 🟡 | hide |
| Models at runtime | ✅ | ✅ | ✅ | ✅ | typed id |
| Sessions started in a terminal | ✅ | ✅ listed over the API, their state read off files; a waiting approval is not seen; taken over once closed there | 🟡 text table | 🟡 | Orbital sessions only |
| **Account and shipping** | | | | | |
| Consumer subscription in a third-party app | see below | 🟡 local or open-source apps | ✅ around the unmodified agent | ❓ | API key |
| API key | ✅ | ✅ | ✅ Gemini models only | ✅ | – |
| Several accounts | ✅ | ✅ `CODEX_HOME`, a profile each | 🟡 undocumented | ✅ `GROK_HOME` | one account |
| May be bundled | the CLI is not | ✅ Apache-2.0, 390–515 MB | ❌ proprietary | ❓ | user installs it |
| Interface stability | undocumented parts | 🟡 "may change without notice" | 🟡 near-daily releases | 🟡 two lines mid-migration | defensive driver |

## Terms

- **OpenAI.** App-server's ChatGPT login may be used by "a local or open-source
  application", but "has never been permitted for commercial or hosted
  services". OpenAI points new apps at Sign in with ChatGPT, which hides usage
  limits and has one-hour tokens. A relay the user runs, which passes encrypted
  frames to an agent on the user's own computer, does not read as a hosted
  service; a paid relay might, and would need asking.
- **Google.** "Running the unmodified Antigravity harness", also wrapped "with a
  third-party user interface (e.g., via agent client protocol)", is permitted.
  Taking its login tokens elsewhere is not. A separate pilot, using an Ultra
  plan directly in seven listed apps until 2027-01-09, is not this route.
- **xAI.** Nothing found that allows or forbids it. Ask before promising it.
- **Anthropic.** The legal page does not permit third-party developers to offer
  Claude.ai login or to route requests through a user's plan; the help centre
  describes Agent SDK use drawing on the plan. This concerns Orbital as it is
  today, and was read only in passing.

## What Orbital would have to change

As it was on the day of reading. For Codex this has been done since
([[2026-12-29-more-than-one-ai-provider-design]]).

There is no notion of a provider in the database, on the wire or in settings.

- **Deep in Claude's shapes:** decoding of SDK messages in
  `server/src/runner/runner.ts`, reading of transcripts, limits and login by
  Claude directory, and about ten places in the web app that read raw tool
  names and inputs.
- **Already neutral enough:** message roles, statuses, the decision envelope,
  harness logic, notes, tags, alerts, the relay and the device group.

Worst risks first:

1. A turn end read wrongly shows a false "needs you".
2. Uuid chains reach rewind, the walkthrough and the database.
3. Permission modes loosely mapped onto a sandbox policy are a security hole.
4. `server/src/stats/pricing.ts` prices any unknown model as Sonnet.
5. An older phone or group member would take another provider's session for
   Claude's.
6. Grok reads Claude Code's hooks, MCP servers and skills, so a user's Claude
   hooks would fire in Grok sessions too.

## Ways to build it

| way | gains | costs |
|---|---|---|
| **Orbital's own provider interface**, native drivers for Claude and Codex, one ACP driver for the others (recommended) | Claude loses nothing; each provider shows what it really can | the runner has to be split first |
| Everything over ACP | one integration | Claude loses edited input, MCP control, pinned ids and terminal sessions; steering is unreliable |
| An own agent over the model APIs | full control | tools, sandbox, permissions and prompts are ours; most subscriptions are lost |

T3 Code and Paseo, two open-source apps of the same kind, both took the first
way: one normalised event stream, capabilities declared by the provider and
read by the UI, and an "unknown" tool kind that keeps the raw data.

## Open until an agent is run

- Codex, with an account: whether the models use plan mode's questions and Orbital's
  `ask_user` when they should, how they take tools given to them directly, whether
  a compaction OpenAI's server does is reported the same, limits, and a model
  swapped for another.
- Antigravity: how a finished plan is approved over ACP, and whether compaction
  is reported.
- Grok Build: which internal route 2.x takes, what `x.ai/*` carries there, and
  whether subscription login works over ACP.

## Sources

- Codex: [app-server](https://learn.chatgpt.com/docs/app-server),
  [protocol types](https://github.com/openai/codex/tree/rust-v0.180.0/codex-rs/app-server-protocol),
  [approvals and sandbox](https://learn.chatgpt.com/docs/agent-approvals-security),
  [Sign in with ChatGPT](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)
- Antigravity: [ACP](https://antigravity.google/docs/ide/extensions/acp),
  [changelog](https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md),
  [hooks](https://antigravity.google/docs/hooks),
  [terms](https://antigravity.google/terms),
  [pilot for listed apps](https://aistudio.google.com/docs/google-ai-plan-in-other-apps),
  [end of Gemini CLI for consumers](https://developers.google.com/gemini-code-assist/docs/deprecations/code-assist-individuals)
- Grok Build: [headless and ACP](https://docs.grok.com/build/cli/headless-scripting),
  [hooks](https://docs.grok.com/build/features/hooks),
  [sandbox](https://docs.grok.com/build/features/sandbox),
  [project rules](https://docs.grok.com/build/features/project-rules).
  Its public source stops at 1.0.45, so most `x.ai/*` rows are 1.x facts.
- Anthropic: [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance),
  [Agent SDK with a plan](https://support.claude.com/en/articles/15036540-use-the-agent-sdk-with-your-claude-plan)
- Prior art: [T3 Code](https://github.com/pingdotgg/t3code)
