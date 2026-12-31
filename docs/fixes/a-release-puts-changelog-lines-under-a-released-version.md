---
id: a-release-puts-changelog-lines-under-a-released-version
title: A release puts changelog lines under a released version
status: backlog
type: fix
domain: ci
related:
  - 2026-12-03-release-branch-harness-design
tags:
  - release
  - changelog
---
# A release puts changelog lines under a released version

Happened in the 0.58.0 release and was put right by hand.

`scripts/release-branch.mjs merge` resolves a changelog conflict by keeping
both sides, ours first (`unionConflicts`), and tidies `[Unreleased]`. When a
version was released after a PR's branch was cut, the conflict spans the new
version's heading. The PR's lines then follow that heading and land in the
released section: the line of #275 went under 0.57.1.

The lines a PR adds to its own `[Unreleased]` should be gathered from the PR
against its merge base and put under ours, with the released sections taken
from the release branch as they are.
