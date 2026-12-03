---
id: a-release-branch-merges-locally-and-pushes-once
title: A release branch merges its PRs locally and pushes once
type: adr
status: in-force
related:
  - 2026-12-03-release-branch-harness-design
tags:
  - release
---

# A release branch merges its PRs locally and pushes once

## Context

A release gathers several PRs into a `release/<date>` branch
(spec 2026-12-03-release-branch-harness-design). GitHub should show each
of them merged. Almost every PR adds lines under the same
`## [Unreleased]` heading of a changelog, and Dependabot PRs all rewrite
`package-lock.json`. So the second and later PRs of a batch usually
conflict with what went in before them.

## Decision

`scripts/release-branch.mjs merge` merges each PR's head
(`refs/pull/<n>/head`) into a local checkout of the release branch with
`--no-ff`. It resolves the changelog and lockfile conflicts itself. The
branch is pushed once at the end. GitHub marks a PR merged as soon as its
head commit is in its base branch, so every PR whose base was pointed at
the release branch shows as merged after that push.

## Alternatives

`gh pr merge` for each PR: simpler, but GitHub cannot resolve a
conflict. Every changelog conflict would stop the run and need a hand edit
on the PR's own branch. A Dependabot branch would also need a rebase
request and a wait.

## Consequences

The merge commits are made locally under the maintainer's git identity,
not by GitHub. The `pre-commit` gitleaks scan runs on each of them. A
conflict outside the changelogs and the lockfile still stops the run.
