---
id: 2026-12-03-release-branch-harness-design
title: A release branch gathers finished PRs under one version bump
type: spec
status: active
domain: release
related:
  - a-release-branch-merges-locally-and-pushes-once
  - a-changelog-per-shipped-app
  - a-version-ships-once-from-one-workflow
tags:
  - release
---

# A release branch gathers finished PRs under one version bump

## What it is for

Feature and fix PRs are opened without a version bump. A release gathers
a batch of them into one branch, bumps each app they reach once, and
opens one PR into `main`. Before this, the maintainer did it by hand: a
`release/<date>` branch, each PR's base pointed at it so GitHub shows it
merged, the PRs merged in, the versions and changelogs bumped, and a
release PR written to the template (#224 is one).

The Orbital harness template **Release** walks a session through it. Its
deterministic half lives in `scripts/release-branch.mjs`, so each run does
the same thing and `scripts/release-branch.test.mjs` covers it. The
session handles the parts that need judgement: picking the PRs, resolving
a code conflict, the changelog line for a dependency, and the PR description.

## The steps

1. **Collect.** Input: a PR range (`150-157`, `150-153,160`). `collect`
   reads each PR in it and every open Dependabot PR on `main`, and marks
   what keeps one out: merged or closed, draft, conflicting, failed
   checks, a base that is neither `main` nor another candidate. A PR
   stacked on a candidate goes in after it; Dependabot goes last. For each
   PR it also lists the apps its paths reach and any of those apps whose
   changelog the PR leaves without a line.
2. **Select (gate).** The maintainer confirms the PRs and their order.
   Nothing on GitHub changes before this.
3. **Start.** `branch` names the branch, `release/<today>`, with `-2` and
   up when one exists. `start` pushes `origin/main` to it and points every
   selected PR's base at it.
4. **Merge.** In a worktree on the release branch, `merge` merges each PR's
   head with `--no-ff` in the confirmed order. Lines added to a changelog's
   `[Unreleased]` by two PRs are kept from both and grouped under one
   heading each. A conflicting `package-lock.json` is regenerated from the
   merged `package.json` files. Any other conflict stops the run. The
   session then either resolves it or, if the maintainer says so, drops
   that PR (`git merge --abort`, `restore` its base). A
   Dependabot PR whose package ships in an app gets the line
   "Updated dependencies" in that app's changelog. One push follows, and
   `verify` checks that GitHub shows every PR merged.
5. **Proposal (gate).** `proposal` reads each app's `[Unreleased]`:
   anything under `### Added` asks for minor, anything else for patch,
   nothing for no bump. The session adds what the changelog cannot say: a
   native phone change (Android, iOS, Capacitor config) needs a native
   bump, and a change a shipped Mac, phone or relay can no longer talk to is
   breaking. The maintainer approves or changes the levels.
6. **Bump.** `bump desktop=minor mobile=patch …` changes each version and
   its copies (`package-lock.json`, `versionName`/`versionCode` in Gradle,
   the Xcode project) and turns `[Unreleased]` into the dated version.
   `node scripts/check-versions.mjs --base origin/main` must pass. One
   commit: `Release <date>: desktop X, phone Y`.
7. **PR.** The release PR into `main`, titled like its commit, with a
   description written to the PR template. It lists the released PRs in
   merge order. The labels are the union of the released PRs' labels.
8. **Checks.** The session waits for every check. A failure is reported
   with its log and not fixed by the harness. The harness ends there:
   merging the release PR is the maintainer's.

`restore <prs>` points PRs back at `main`, for a run abandoned after step 3.

## Scope

- For: the maintainer, releasing.
- Lives: a script in `scripts/` and a harness template saved in Orbital's
  settings; nothing in any app changes.
- An existing user notices: nothing.
- Can be set: nothing.

## Phone

Left out on purpose: a release is run on the Mac, in a session that edits
the repository. The release it produces reaches the phone the usual way.
