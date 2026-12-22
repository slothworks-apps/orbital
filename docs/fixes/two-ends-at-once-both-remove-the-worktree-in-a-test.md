---
id: two-ends-at-once-both-remove-the-worktree-in-a-test
title: The test of two Ends arriving together fails now and then
status: backlog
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

## What is not known

Whether only the test is racy, or two Ends can really both start a removal.
The second would be a product bug: the worktree removed twice, the second
attempt failing after the user was told it went through.

## Fix

Read how End claims the removal: it should be claimed synchronously, before
the first `await`, so the second request sees it. If it already is, make the
test wait on what it asserts instead of on timing.
