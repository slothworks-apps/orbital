---
id: a-fork-moves-as-the-sdks-own-fork-over-a-memory-store
title: A fork moves to another device as the SDK's own fork over an in-memory store
status: in-force
type: adr
domain: sessions
related:
  - 2026-11-29-fork-and-handoff-design
  - device-federation
  - why-orbital
tags:
  - server
  - remote
---
# A fork moves to another device as the SDK's own fork over an in-memory store

## Context

A fork on this device is the CLI's own: `resume` with `forkSession: true`.
On another member the transcript is not there. It has to travel, and the
member must end up with a session of a new id whose file the CLI resumes —
without a second session under the original's id appearing anywhere, since
federation refuses to hold one id on two devices.

## Decision

The source sends the original's `.jsonl` as it is over the channel's chunked
`blob_put`, typed `application/x-claude-transcript+jsonl`; the member stages
it outside the image store and outside `~/.claude`. `POST
/api/sessions/fork-in` then runs the Agent SDK's `forkSession` with a
`sessionStore` that serves the staged entries and keeps what the fork
appends in memory. The member writes only the fork, as
`<its default directory>/projects/<the SDK's project key>/<new id>.jsonl`,
and resumes it. A member announces `fork-in` in its hello; one that does not
is not offered.

## Ruled out

- **Copy the file under its own id, then resume with `forkSession` there.**
  The member's watcher would index the copy as a session with the
  original's id.
- **Rewrite the ids in Orbital.** A transcript format of Orbital's own over
  the CLI's (`why-orbital` → Nothing locks you in); the SDK already does it.
- **Fork on the source and send the result.** Would write a fork file on the
  source too, or rely on the same in-memory store there and the target's
  project key computed away from the target.

## Consequences

`sessionStore` is marked alpha in the SDK. `forkTranscript.test.ts` runs the
real `forkSession` over a store, so an SDK upgrade that changes it fails
there. The source's subagent transcripts do not travel; the fork starts
without file-history snapshots, as any SDK fork does.
