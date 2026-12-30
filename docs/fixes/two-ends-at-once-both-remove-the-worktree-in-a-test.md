---
id: two-ends-at-once-both-remove-the-worktree-in-a-test
title: The test of two Ends arriving together fails now and then
status: done
type: fix
domain: server
tags:
  - server
  - tests
  - flaky
  - worktrees
---
# The test of two Ends arriving together fails now and then

## What happens

`server/test/worktreeEndToEnd.test.ts` → "removes once when two Ends arrive
together" sends two `POST /api/sessions/:id/end` with `removeWorktree` at
once and expects one to remove the worktree and the other to answer
`not_worktree`. On CI both sometimes answer `{ ok: true }`:

```
AssertionError: expected [ { ok: true }, { ok: true } ] to deeply equal ArrayContaining{…}
```

Seen on PR #250 (2026-12-10) and on the release PR #263 (2026-12-22); the
same commit passes on a rerun and passes locally.

## Cause

A product bug, not only a racy test. The second End read the worktree's
state in several git calls. When the first End's removal ran and finished
between those calls, its claim (`removing`) was gone again by the time the
second End looked, so the second claimed a removal of its own. It answered
`{ ok: true }`, and git then refused the missing directory, which left an
error in the log. Nothing was removed twice.

## Fix

`WorktreeService.remove` also checks that the worktree is still there after
reading its state. A test holds the second End back until the first removal
is over, so the order no longer depends on timing.
