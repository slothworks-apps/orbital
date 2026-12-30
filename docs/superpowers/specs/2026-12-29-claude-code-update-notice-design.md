---
id: 2026-12-29-claude-code-update-notice-design
title: Telling the user a newer Claude Code is out
type: spec
status: done
domain: sessions
related:
  - 2026-10-08-builds-for-testers-design
  - 2026-09-21-settings-sections-design
tags:
  - claude-code
  - updates
  - settings
---
# Telling the user a newer Claude Code is out

Orbital runs the user's own Claude Code, and what Claude Code can do decides
what Orbital can offer: the model menu is the list the installed CLI reports
(`supportedModels()`), so a model released after the installed version is
simply not there. Nothing in Orbital says why. Settings prints the installed
version and nothing about whether it is current.

This spec makes Orbital notice a newer Claude Code and say so, the way it
already says a newer Orbital is out. Orbital tells; the user updates.

## What gets built

Canvas `Feature - Claude Code update`, artboards **82a** (the main view, in
both themes), **82b** (the message, every state) and **82c** (the Settings
row at the usual and the narrowest width).

### The check

The server compares the version of the CLI it spawns with the newest one
of the channel that installation follows
(`server/src/claudeCodeUpdate`).

- **Installed version.** Asked of the CLI (`claude --version`). The server
  looks at the binary on disk every half minute — its resolved path and
  modification time, nothing run — and asks again only when that changed.
  So an update made while the message shows is seen within moments, and
  the Settings line no longer keeps the version from boot until Orbital
  restarts. When the version changes, every directory's model catalog asks
  the CLI for its models again.
- **Newest version.** One GET to the public npm registry for the dist-tags
  of `@anthropic-ai/claude-code`, at start and every few hours. The request
  carries nothing about the user, the machine or the projects, and no
  version of Orbital. Only values that read as a release are kept.
- **The channel.** Claude Code has two: `latest`, and `stable`, about a
  week behind. The registry has a tag for each, and an installation is
  compared with its own: the `claude-code` cask and a native install set to
  `autoUpdatesChannel: "stable"` follow `stable`; everything else follows
  `latest`. Compared with `latest` alone, a stable install would be told
  about a release its own command does not install.
- **Result.** Settings beside `claude_code_version`: the newer release (or
  empty), the command, how it was installed, when the registry last
  answered, and whether the last check failed. Each change is published on
  the settings topic, so open windows follow without a route of their own.
  A failed check (offline, registry down, an answer without a release)
  keeps what is stored.
- **When there is nothing to compare.** No check when the CLI is `missing`
  (that state has its own surface) or `bundled` (development: the version
  is the SDK's, and updating it is an `npm install`).

### On the map

A message of a new kind, `claude-code`, in the map's notice queue
(`lib/noticeQueue`), second in order after the app's own UPDATE. Its head
is `CLAUDE CODE · <version>`; it says both versions, that new models and
options show up once Claude Code is updated, and the command for this
installation.

- **Copy command** copies the command as one line. It does not end the
  message: the command stays in view while it is pasted, the button becomes
  **Done**, a receipt line appears, and **Copy again** is beside it.
- **Done** and **×** end it, for that release for good
  (`claude_code_skipped`). A release after it gets its own single message.
- **No command** (Orbital cannot tell how it was installed): a sentence
  that says so, and **Installation guide ↗** opens the setup page; then
  Done, as above.
- **Installed while showing.** If the version on screen gets installed, the
  words swap in place: it is installed, new sessions use it, and sessions
  already running keep the old one until they restart. **OK** ends it. A
  message still waiting in the queue drops out unseen.
- It waits its turn like any notice. It makes no sound, raises no system
  notification, puts no badge anywhere, and uses no colour but the toast's
  own.
- It never starts the update itself (see Out of scope).

### In Settings

The versions at the foot of the Settings sidebar keep `orbital …` and
`claude-code …` as they were. The `claude-code` line grows only when there
is something to say: `→ <version>`, the command in a well with **Copy
command** (or **Setup page ↗** when there is no command), and under it
`checked today 14:20` — `latest · checked …` when a check that worked found
nothing newer. Its tooltip says how often Orbital checks and how Claude
Code was installed. A failed check shows nothing of its own: what was last
known stays, with the time of the last check that worked.

There is no switch and no Check now: the check always runs, like the app's
own update check.

### The command

Which command updates Claude Code depends on how it was installed. The
server works it out from the resolved path of the CLI:

| the path resolves into | command | channel |
|---|---|---|
| Homebrew's `Caskroom/claude-code@latest` | `brew upgrade --cask claude-code@latest` | latest |
| Homebrew's `Caskroom/claude-code` | `brew upgrade --cask claude-code` | stable |
| the native installer's `claude/versions/<version>` | `claude update` | `autoUpdatesChannel` in the default Claude directory's `settings.json` |
| a `node_modules/@anthropic-ai/claude-code` | `npm install -g @anthropic-ai/claude-code@latest` | latest |
| anything else | none | latest |

A cask name is matched against the two known ones and never copied from
the path, since the command ends up on the clipboard. A path set by hand
in Settings is classified the same way.

### Where the build leaves the canvas

- **WSL is not an installation kind.** The canvas draws it as "npm in
  WSL". Inside WSL Claude Code can come from any of the kinds above, so WSL
  only changes the words around the command: the line above it names the
  distribution the server runs in, not "Ubuntu", and the Settings row adds
  "in the WSL shell, not PowerShell".
- **No command with `--prefix`.** The canvas's long command is a layout
  case. A global npm install takes its prefix from npm's own configuration,
  so the command is always the short one.
- **The newest version follows the channel**, where the canvas says the
  registry's `latest` tag (see The check).
- **The existing lines keep their ink.** The canvas draws the foot's
  resting text fainter than the app has it today; the lines that were
  there are not restyled by this.

## Scope

- **Who it is for.** Everyone who runs Orbital on their own Claude Code,
  which is everyone outside development. The missing model in the menu is
  the commonest way an old CLI shows.
- **Where it lives.** On by default, not Labs and not an option: it extends
  two things that exist (the notice queue, the version line) and adds no
  surface. `why-orbital.md` has new features arrive off and rules out
  notifications nobody asked for; this follows the app's own update notice
  instead, because a message that has to be switched on never reaches the
  person it is for, who does not know an old CLI is the reason a model is
  missing.
- **What someone updating notices.** The version line in Settings says
  whether Claude Code is current, and one message on the map when a newer
  version is out, until it is skipped or installed.
- **What can be set.** Nothing. The message is skipped per version with ×.
  The cost of that: the request to the npm registry cannot be turned off.

## Phone

Left out on purpose. The phone cannot update the CLI on the Mac, and the
message's one action is copying a command meant for the Mac's shell. The
settings the check writes travel with the rest of the settings, so nothing
has to be added to the allowlist and an older Mac changes nothing for the
phone. Showing the two versions in the phone's device details is an idea
for later, not part of this.

## The three systems

- **macOS.** As above.
- **Windows.** The server runs inside WSL and so does the CLI: the check
  and the path classification run there unchanged, and the command is one
  for the WSL shell. The message says so and names the distribution, since
  a Windows user's first shell is not that one. Not run on Windows.
- **Linux, desktop and headless.** As macOS; not run on Linux. On a headless server the
  message shows in whichever window is attached to it; in a group, each
  device checks its own CLI and the message speaks only for the device the
  window is on. Other members' Claude Code versions are not shown.

## Out of scope

- **Updating from Orbital.** Running the command for the user means knowing
  every installation kind well enough to run it unattended, with sessions
  working on the binary being replaced. Worth an idea once the notice has
  been lived with.
- **Release notes of Claude Code.** The message does not say what is new.
- **A minimum version.** Orbital does not refuse to run on an old CLI.

## Open questions

- **A release moments old.** Homebrew's cask can trail the registry's tag
  by the time its own automation takes. In that window the copied command
  installs nothing and, after Done, the message does not return for that
  release; the Settings row still shows it. Not seen while building; if it
  turns out to matter, the message can wait until a release is some hours
  old.
- **The model menu could say why a model is missing.** Not drawn, and a new
  element; an idea for later.

## Tests

Worth testing: classifying a CLI path into an installation kind, comparing
versions (including a pre-release and an unparsable answer), and the
skipped-version rule. Not the wording or the look of the message.
