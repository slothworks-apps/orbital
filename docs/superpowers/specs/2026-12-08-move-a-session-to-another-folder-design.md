---
id: 2026-12-08-move-a-session-to-another-folder-design
title: Move a session to another folder — when its folder is gone, by hand, or when the agent is asked
type: spec
status: done
domain: sessions
related:
  - a-session-has-a-home-and-a-working-tree
  - 2026-11-02-work-in-a-worktree-design
  - orbital-makes-the-worktree-and-names-its-branch
tags:
  - git
  - worktree
  - sessions
  - ui
---

# Move a session to another folder

## The problem

Two reports, one cause.

1. **A misleading crash.** Writing to a sleeping session whose folder no
   longer exists fails with *"Claude Code native binary at
   /opt/homebrew/bin/claude exists but failed to launch … libc … musl …"*.
   The binary is fine. Node's `spawn` reports `ENOENT` when the `cwd` it is
   given does not exist, the SDK sees the binary on disk and blames the
   binary. The usual way to get there: a session launched in a worktree, the
   PR merged, the worktree removed, then one more message.
2. **A session cannot leave its worktree.** A session launched in a worktree
   has its CLI process rooted there. When it is told "switch to the main
   checkout", every `cd` out of the worktree is reset by the CLI ("Shell cwd
   was reset to …/worktrees/…"), so the header keeps showing the worktree —
   truthfully — while the conversation believes it moved. Then the worktree
   is removed and case 1 follows.

Both are fixed by one mechanism: **stop the session's process and resume the
same conversation with another `cwd`.** Verified against the CLI
(2.1.332): `--resume <id>` from another folder keeps the whole conversation,
and the CLI keeps appending to the *same* transcript file in the original
project directory; only the new entries carry the new `cwd`. So history,
the transcript watch and `project_dir` stay as they are, and the working
tree (`a-session-has-a-home-and-a-working-tree`) follows the new `cwd` by
itself once a turn has run there.

## Behaviour

### The check

Before Orbital spawns the CLI for a session — a revive (composer, limit
reset, harness, login continuation), a rewind's resume, Clear's new
session — it checks that the `cwd` it is about to pass exists and is a
directory. When it is not, nothing is spawned:

- a revive answers with a new delivery outcome, `folder_missing`, and the
  message that was being sent is **kept**, not lost;
- every other start throws a `FolderMissingError` whose message says what
  happened in plain words ("The session's folder no longer exists: <path>"),
  never the SDK's libc sentence.

`Runner.start` itself refuses a missing `cwd` with that error too, so no
caller can reach the SDK's misleading message again.

### What is offered when the folder is gone

The web shows, where the send failed, that the folder is gone and offers
where to continue. The options come from `GET /api/sessions/:id/relocation`:

- **Restore the worktree** — offered when the missing folder is (or is
  inside) a worktree under `<repo>/.claude/worktrees/<name>`, the repo still
  exists, and the session's branch still exists locally or on `origin`. The
  branch is the last `gitBranch` the session's transcript recorded. Orbital
  runs `git worktree prune`, then `git worktree add <same path> <branch>`
  (tracking `origin/<branch>` when only the remote has it). The session's
  `cwd` does not change: it resumes exactly where it was.
- **Continue in <folder>** — offered when a git repository to continue in
  can be found: for a worktree, its main checkout (`repoOfWorktreeDir`);
  otherwise the root of the repository the nearest existing folder above
  the missing one is in. A folder that is no repository (`~/Projects`, the
  home) is never offered. The label names the folder, and the session's
  home moves there (see *The home moves*).

After the choice the kept message is sent the normal way, which revives the
session in its (new or restored) folder. When neither option exists, the
notice says so and offers nothing; the message stays in the composer.

### Moving a session by hand

The session's menu (the one that already offers the worktree removal) gets
**Move to the main checkout** for a session whose working tree is a linked
worktree. It does what *Continue in <folder>* does, while the worktree
still exists — the worktree is not touched, removing it stays the existing
action.

A session that is working is moved when its turn ends: the move is
recorded on the session's row (so a restart carries it out), and the
process is stopped once nothing would be cut off — no turn running, no
decision waiting, no message sent during the turn and still to come. An
idle or sleeping one is moved at once. Moving writes the new folder first
and then stops the process, so a message arriving meanwhile resumes the
session in the new folder; the next message resumes it there, exactly as a
sleeping session wakes. A move whose process will not stop is undone,
recorded in the error log (`move_failed`) and said in the session.

### Moving a session when the agent is asked

A new control operation, `move_session` (`POST /api/sessions/:id/move`,
params `id`, `to: 'repo' | <absolute path>`), available to `orbital_act`.
Unlike most acting operations it **may target the caller**: that is the
point — "switch to the main checkout" said in a session lets the agent call
`move_session` on itself. On the caller it is always deferred to the end of
the current turn (the process cannot be stopped under the tool call that
asked for it). The tool's answer tells the agent that the move happens when
this turn ends and that from the next message on it works in the new
folder, so the agent can say so instead of `cd`-ing.

The target must be an existing directory. `to: 'repo'` means the main
checkout of the session's current worktree, and is refused (`not_in_worktree`)
when the session is not in one.

### The home moves

`a-session-has-a-home-and-a-working-tree` says the home "does not move".
That stays true for everything the CLI does; it changes only by a
relocation, which writes the new folder to the row's `cwd`. The map cluster,
tags and title fallback follow, which for a worktree → its own repo is the
same project.

Until the first turn in the new folder records a `cwd`, the transcript's
last `cwd` still names the old one. The working tree must not read that
stale `cwd` as current: a relocation is newer than every transcript entry
before it, so the header shows the new folder at once.

## Scope

- **For whom:** everyone who uses worktrees from Orbital — the default way
  to launch parallel work — and anyone whose session folder disappears.
- **Where it lives:** on by default. The check and the notice replace a
  crash, so there is nothing to opt out of; the menu item appears only on
  worktree sessions; the operation is one more `orbital_act` operation.
- **What someone updating notices:** a session with a removed folder now
  offers to continue instead of failing with a libc error; worktree sessions
  have one more menu item; "switch to the main checkout" can actually
  switch.
- **Settings:** none. The move is always an explicit act (a click or an
  agent's operation call, which goes through the usual permission card).
- Terminal sessions are not moved: a session a terminal owns refuses with
  `terminal`, as sending to it does.

## Phone

Built for the phone too: a session whose folder is gone is most likely
written to when the Mac is out of reach. The routes go on the allowlist
(`GET …/relocation`, `POST …/relocate`, `POST …/move`); the phone shows the
same choice where a send fails with `folder_missing`, and its session menu
offers *Move to the main checkout* on worktree sessions.

The phone updates before the Mac, so the new UI is gated in `MAC_FEATURES`:
against a Mac without these routes the phone shows only a plain sentence
for the failed send, never a choice it cannot carry out. An older phone
(0.29.0) against a newer Mac is not so lucky: its send gets a 409
`folder_missing`, and its error path shows only the bare code, "folder
missing", on the composer's error line, without the sentence and without
putting the message back in the composer. Updating the phone is the fix.

## Not in this change

- Removing the worktree as part of a move (it stays its own action).
- Moving a session between two existing worktrees by hand (the operation
  takes any path, the menu offers only the main checkout).
