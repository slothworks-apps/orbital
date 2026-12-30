---
id: removing-a-large-worktree-is-cut-off-halfway
title: Removing a large worktree is cut off halfway
status: done
type: fix
domain: server
related:
  - 2026-11-02-work-in-a-worktree-design
tags:
  - server
  - worktrees
---
# Removing a large worktree is cut off halfway

## What happened

On 2026-12-30 two worktrees ended with "git worktree remove failed." in the
error log and no reason. Both folders were still there with 1,122 tracked
files deleted and part of `node_modules` gone, and still registered in git.

## Why

`git worktree remove` ran under the limit of any local git command,
`GIT_TIMEOUT_MS`. Git deletes the files one by one, `node_modules` among
them, which takes longer than that on a busy disk. The process was killed in
the middle, with nothing on its stderr. Trying again was then refused, since
the deleted files read as uncommitted changes.

## The fix

- A removal has a limit of its own, `WORKTREE_REMOVE_TIMEOUT_MS`.
- While git deletes, the worktree is claimed (`WorktreeService.claim`), as End
  already did: it is not offered again with its deleted files read as changes.
- A phone or another device waits as long for the answer
  (`slowRequestTimeoutMs`).
- A removal that still runs out of time says so in the log.

A folder left behind by the old limit is finished with
`git worktree remove --force <path>` from the main checkout, once
`git status` in it lists only deleted files. The branch stays.
