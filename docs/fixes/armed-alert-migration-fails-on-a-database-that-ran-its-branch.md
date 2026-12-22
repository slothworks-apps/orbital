---
id: armed-alert-migration-fails-on-a-database-that-ran-its-branch
title: The armed-alert migration fails on a database that ran its branch build
status: done
type: fix
domain: server
related:
  - 2026-12-21-armed-alert-design
tags:
  - server
  - migrations
  - armed-alert
---
# The armed-alert migration fails on a database that ran its branch build

## What happens

A database that ran the armed-alert branch before the 2026-12-21 release has
the migration recorded as `0047_armed_alerts`, with a later `when` than the
release's `0047_stats_findings_dropped`. In the release the armed-alert
migration is `0048_armed_alerts` (same SQL). On such a database the migrator
skips 0047, since its `when` is lower than the newest one recorded, then runs
0048, whose first `CREATE TABLE alert_log` fails with "table already exists".
`openDb` throws on a failed migration on purpose, so the server does not
start.

## Who is affected

Only a database a branch build of the armed alert ran against — a dev server
uses the installed app's data folder unless `ORBITAL_DATA_DIR` is set. A
database from a released version ends at `0046_session_notes` and upgrades
correctly.

## Repair

Before starting 0.56.0 on such a database: drop `alert_log`,
`alert_proposals`, `armed_alerts` and the column `harness_templates.ring_steps`,
and delete the newest row of `__drizzle_migrations`. The release's 0047 and
0048 then run in order.

## Decision

Not fixed in code: no released build can leave a database in this state, and
SQLite has no guarded `ADD COLUMN` to make 0048 idempotent in plain SQL. The
repair above is the answer for a database a branch build touched.
