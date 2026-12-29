---
id: try-codex-sessions-before-a-release
title: Try Codex sessions before a release
type: runbook
status: in-force
domain: sessions
related:
  - record-codex-sessions-for-the-tests
  - 2026-12-29-codex-a-working-session-design
  - 2026-12-29-codex-control-design
  - 2026-12-29-codex-history-and-account-design
  - run-orbital-on-an-ubuntu-server
  - install-orbital-on-windows
tags:
  - codex
  - release
  - tests
---
# Try Codex sessions before a release

Codex sessions were built against the real `codex` with a made-up model and a made-up
account, on a Mac. This is what only a real account, another system or a phone can show.
Do it once before the first release with Codex in it. After that, repeat the parts a
change touches, and the first part when Codex has a new version.

It costs some of the plan of the account used. Work in a throwaway repository: several
steps let an agent change files.

## Before you start

1. Run what needs no account
   ([[record-codex-sessions-for-the-tests]]): `check.ts` and `endToEnd.ts`, against the
   version of Codex you will use.
2. Install the build you are about to release, not `npm run dev`.
3. Have a ChatGPT plan with Codex in it. A second account is needed for one step.
4. Turn on Settings → Experimental → Providers other than Claude.

Write a `fix` document for whatever does not hold and is not repaired at once. Leave out
account names, e-mails and what the sessions said: the repository is public.

## An evening with a real account

Use Codex for real work, and see to it that each of these comes up.

### Login and limits

| do | expect |
|---|---|
| Log in from Settings → Experimental | The browser opens once. The card then shows the e-mail and the plan by its right name. |
| Cancel a login, then log in again | "Nothing was changed", and the second one works. |
| Switch account to a second one, then back | Limits and the card follow. A running session keeps the old account until it starts anew. |
| Open Limits | The same windows and reset times as `/status` in Codex's terminal. |
| Go on until a limit is used up, if you can | The session says when it resets, and goes on by itself then. A picture refused for a limit says so too. |

### How the models behave

| do | expect |
|---|---|
| Give a vague task in Ask for approval | The model asks on the question card (`ask_user`), not in plain text. |
| Leave that question for an hour, then answer | The answer arrives, and the usage did not grow meanwhile. |
| Run a task in Plan | A plan card. Approved, the session goes on in Ask for approval. |
| Ask for something outside the folder, and for the network | The card says what it needs. The reason is the model's own. |
| Run the same in Approve for me | Few cards; a refusal of the reviewer leaves a quiet row. |
| Ask for a picture | It has its place at once, then opens in the media viewer. |
| Ask for two subagents and a dev server | Two moons with transcripts. The server is listed after the turn, with output and Stop. |
| Fill the context until it compacts by itself | A compaction row, with sizes. OpenAI's server can do this one, which was never seen. |
| Have a Claude session start a Codex one, and back | Each uses Orbital's tools and answers the other. Its message names the sender. |
| Start a harness with a reviewer | Codex reviews; `claude` is not started for it. |

### History and stats

| do | expect |
|---|---|
| Fork a session whose effort is not the model's default | The fork runs at the same effort. |
| Rewind to an earlier message and send another | A divider, and the agent does not remember what was dropped. |
| Open the session's stats | Tokens near those Codex shows. The price is marked as an estimate. |
| Look for a row about a swapped model | If Codex answered with another model, the row says so. |

### Terminal sessions and Quit

| do | expect |
|---|---|
| Start `codex` in a terminal and let it work | It appears on the map, working, to read only. |
| Take over while it is open | Refused, with a sentence to close it there first. |
| Close it, wait about a minute, take over | The session goes on in Orbital. |
| Quit Orbital with Codex sessions running, then `pgrep -fl "codex app-server"` | None that Orbital started. A terminal's Codex has a background server of its own; compare with what ran before. |

## Linux

On Ubuntu 22.04 and 24.04, with the `orbital` package
([[run-orbital-on-an-ubuntu-server]]). None of this was ever run there.

1. **The sandbox.** Start a session in Ask for approval and have it run a command, then
   write a file in the folder. Ubuntu 24.04 restricts user namespaces, which Codex's
   sandbox needs: if every command fails or asks to leave the sandbox, look at
   `sysctl kernel.apparmor_restrict_unprivileged_userns` and at the `apparmor` lines of
   `journalctl -k`, and try the same in `codex` in a terminal. If it fails there too,
   follow Codex's own documentation and write the answer into this runbook. Do not switch
   the restriction off for the whole system, and do not use Full access as the way round.
2. **Is it open in a terminal?** Repeat the three steps about the terminal above. On
   Linux this is read from `/proc/locks`, and only its parser is tested. Also kill a
   `codex` with `kill -9`: its session must stop reading as open.
3. **`codex` is found.** The service has no interactive shell, so a `codex` installed with
   npm under nvm may be missing. Set path… must then work.
4. **Login on a server without a screen** goes by code, from the Mac or the phone.
5. **After** `systemctl --user stop orbital`, no `codex app-server` of Orbital's is left.

## Windows with WSL

With Codex installed inside WSL ([[install-orbital-on-windows]]).

1. **Login in the browser.** The page opens in Windows, and sends the answer to
   `localhost:1455`, where Codex listens inside WSL. If the page cannot reach it, log in by
   code from another device and write down which WSL network mode it was.
2. **The sandbox, and a terminal's sessions,** as on Linux, in the distribution Orbital
   uses.
3. **A folder under `/mnt/c`:** an edit, an approval and a diff.
4. **Quit** the app, then `wsl -d <distribution> pgrep -fl "codex app-server"`: none that
   Orbital started. Quit stops the server inside WSL, and its Codex must go with it.

## A phone and a second device

1. **Start a session on Codex** from the phone; approve, answer a question, approve a plan,
   open a subagent.
2. **Log in by code** from the phone. The code is typed into OpenAI's page, nothing is
   pasted back.
3. **An older phone** with this Mac: the session shows its name and state, and says to
   update. **This phone** with an older Mac: only Claude is offered.
4. **Two devices in a group.** Switch Codex off on one. The switch belongs to the group,
   so Codex sessions leave both, and an open session of theirs closes. They keep running,
   and come back on both with the switch. Do it once more with one device asleep: it follows
   when it wakes.
5. **A session on the other device:** start a Codex one there, where Codex is not
   installed. The launch is refused with a sentence, not left hanging.
6. **Switched off on the phone's Mac** while a Codex session waits: no notification comes,
   until the switch is on again.

## Afterwards

- Take what held out of the "Not tried" parts of the three specs, and correct what did not.
- Codex may leave Experimental only when every part above was done.
