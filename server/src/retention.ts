/**
 * Settings → General → "Delete sessions older than" (spec
 * 2026-09-21-settings-sections-design § 4).
 *
 * The only destructive setting in the dialog, so the rules it obeys are worth
 * stating in one place:
 *
 * - **It is off by default and can always be turned off again.** `'never'` is
 *   not a very large number of days, it is the absence of a cutoff: nothing
 *   is computed and nothing is deleted. Any value that is not a positive
 *   integer reads the same way, so a hand-edited row cannot arm a sweep by
 *   accident.
 * - **It deletes index rows, never transcripts.** `~/.claude` is the CLI's,
 *   and Orbital only ever reads it. Which is why a swept session leaves a
 *   tombstone in `swept_sessions`: without one the indexer, which inserts
 *   every `.jsonl` the database lacks, would put it straight back on the next
 *   scan. The tombstone expires on its own the moment the transcript is
 *   written to again — see the table's comment.
 * - **A pinned session is exempt**, the same exemption the map's release
 *   timer honours ([[the-hole-subsumes-map-declutter]]): a pin is the user
 *   saying "keep this", and a clock must not overrule it.
 * - **A session the Runner still owns is exempt.** `runnerStatus` is non-null
 *   only while this server holds it, and deleting the row under a live
 *   process would leave the Runner writing to a session that no longer
 *   exists.
 * - **A session that has not started is exempt** — one whose worktree is
 *   being set up, or could not be: its first prompt and queue live only in
 *   its setup record, and a sweep would discard them for the user.
 * - **A session with no `lastAt` is exempt.** There is no date to compare, and
 *   guessing one would delete on a null rather than on an age.
 */

import { and, eq, exists, inArray, isNull, lt, ne, not, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import type { OrbitalDb } from './db/database.js';
import { pruneGalaxies } from './galaxies/service.js';
import {
  alertLog, alertProposals, armedAlerts, backgroundTasks, compactionFailures, contextReports, crewAssignments, crewMembers, crewMessages, crewProposals, crews, narrations, pendingRewinds, permissionWaits, rewinds, messageSenders, sessionNotes, standingProposals, sessions, sessionSetups, viewDomainApprovals,
  sessionTags, sweptSessions,
} from './db/schema.js';

/** The "off" value, stored verbatim so the row reads as what the UI shows. */
export const RETENTION_NEVER = 'never';

/** The presets Settings → General offers, in order. */
export const RETENTION_PRESETS = ['30', '90', '365'] as const;

const MS_PER_DAY = 86_400_000;

/**
 * Days to keep, or null for "never delete anything".
 *
 * Deliberately strict: only a positive integer arms the sweep. `'never'`, an
 * empty row, a missing row, `'0'`, `'-30'`, `'30.5'` and outright garbage all
 * disarm it. For a setting that deletes, "I could not read this" has to mean
 * "do nothing", never "assume a default".
 */
export function parseRetentionDays(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed === RETENTION_NEVER) return null;
  if (!/^\d+$/.test(trimmed)) return null;
  const days = Number(trimmed);
  return Number.isSafeInteger(days) && days > 0 ? days : null;
}

/** Epoch ms before which a session is old enough to sweep, or null when off. */
export function retentionCutoff(days: number | null, now: number): number | null {
  return days === null ? null : now - days * MS_PER_DAY;
}



/**
 * The one predicate both the count and the delete run on — see the header.
 *
 * `lastAt IS NULL` needs no clause of its own: `NULL < cutoff` evaluates to
 * NULL in SQLite, which is not true, so an undated session never matches.
 */
function sweepable(cutoff: number, db: OrbitalDb) {
  // A crew's members are in no list and cannot be pinned: they stay as long as their lead does, and go with it.
  const lead = alias(sessions, 'lead');
  const goesWithLead = exists(db.select({ one: sql`1` }).from(crewMembers).innerJoin(lead, eq(lead.id, crewMembers.leadId))
    .where(and(sql`${crewMembers.sessionId} = ${sessions.id}`, lt(lead.lastAt, cutoff), isNull(lead.pinnedAt), isNull(lead.runnerStatus))));
  const inCrew = exists(db.select({ one: sql`1` }).from(crewMembers).where(sql`${crewMembers.sessionId} = ${sessions.id}`));
  return and(
    or(and(not(inCrew), lt(sessions.lastAt, cutoff), isNull(sessions.pinnedAt)), goesWithLead),
    isNull(sessions.runnerStatus),
    // A session that has not started yet keeps its first prompt nowhere
    // else; a clock does not discard it for the user.
    notExists(db.select({ one: sql`1` }).from(sessionSetups)
      .where(and(sql`${sessionSetups.sessionId} = ${sessions.id}`, ne(sessionSetups.phase, 'ready')))),
  );
}

/**
 * How many sessions a cutoff would remove. This is what the confirmation
 * names before anything is deleted, so it has to run the same predicate the
 * delete does — hence `sweepable` rather than two hand-kept copies.
 */
export function countSweepable(db: OrbitalDb, cutoff: number | null): number {
  if (cutoff === null) return 0;
  const row = db
    .select({ total: sql<number>`COUNT(*)` })
    .from(sessions)
    .where(sweepable(cutoff, db))
    .get();
  return row?.total ?? 0;
}

/**
 * Deletes the sessions' rows and every row that hangs off them, as one
 * transaction — the sweep's, or a discard of a session that never started.
 */
export function deleteSessions(db: OrbitalDb, ids: string[], opts: { keepSetup?: boolean } = {}): void {
  if (ids.length === 0) return;
  db.transaction((tx) => deleteSessionRows(tx, ids, opts.keepSetup === true));
}

type Tx = Parameters<Parameters<OrbitalDb['transaction']>[0]>[0];

/** `keepSetup`: a discard's setup row stays as its tombstone until the rollback is done. */
function deleteSessionRows(tx: Tx, ids: string[], keepSetup = false): void {
  tx.delete(sessionTags).where(inArray(sessionTags.sessionId, ids)).run();
  tx.delete(compactionFailures).where(inArray(compactionFailures.sessionId, ids)).run();
  tx.delete(backgroundTasks).where(inArray(backgroundTasks.sessionId, ids)).run();
  tx.delete(pendingRewinds).where(inArray(pendingRewinds.sessionId, ids)).run();
  tx.delete(rewinds).where(inArray(rewinds.sessionId, ids)).run();
  tx.delete(narrations).where(inArray(narrations.sessionId, ids)).run();
  tx.delete(permissionWaits).where(inArray(permissionWaits.sessionId, ids)).run();
  tx.delete(contextReports).where(inArray(contextReports.sessionId, ids)).run();
  tx.delete(viewDomainApprovals).where(inArray(viewDomainApprovals.sessionId, ids)).run();
  tx.delete(messageSenders).where(inArray(messageSenders.sessionId, ids)).run();
  tx.delete(sessionNotes).where(inArray(sessionNotes.sessionId, ids)).run();
  tx.delete(armedAlerts).where(inArray(armedAlerts.sessionId, ids)).run();
  tx.delete(alertProposals).where(inArray(alertProposals.sessionId, ids)).run();
  tx.delete(alertLog).where(inArray(alertLog.sessionId, ids)).run();
  // A crew's own rows go with its lead; a member's place in it with the member.
  tx.delete(crewMembers).where(or(inArray(crewMembers.sessionId, ids), inArray(crewMembers.leadId, ids))).run();
  tx.delete(crews).where(inArray(crews.leadId, ids)).run();
  for (const table of [crewAssignments, crewMessages, crewProposals]) tx.delete(table).where(inArray(table.leadId, ids)).run();
  // A round's own row stays: the record outlives the conversation.
  tx.delete(standingProposals).where(inArray(standingProposals.sessionId, ids)).run();
  if (!keepSetup) tx.delete(sessionSetups).where(inArray(sessionSetups.sessionId, ids)).run();
  tx.delete(sessions).where(inArray(sessions.id, ids)).run();
  pruneGalaxies(tx);
}

/**
 * Delete every session older than the cutoff and return their ids, so the
 * caller can publish one `remove` per row and the open maps drop them
 * without a reload.
 *
 * `session_tags` has no foreign key, so its rows are deleted explicitly —
 * leaving them would accumulate orphans that `effectiveTagIds` would keep
 * resolving for sessions that no longer exist.
 * `compaction_failures` goes the same way: its rows are marks in a transcript
 * no longer shown, and `background_tasks` too — its foreign key declares the
 * cascade, but SQLite enforces none here. `errors` rows are left alone on purpose: the log is a
 * record of what happened, it prunes itself to the newest 1000, and a failure
 * is still worth reading after the session it was about has been tidied away.
 */
export function sweepSessions(db: OrbitalDb, cutoff: number | null, now: number): string[] {
  if (cutoff === null) return [];
  const doomed = db
    .select({ id: sessions.id, theirs: sessions.providerSessionId })
    .from(sessions)
    .where(sweepable(cutoff, db))
    .all();
  if (doomed.length === 0) return [];
  const ids = doomed.map(({ id }) => id);
  // Another provider's conversation is found again by the provider's own id of it.
  const tombstones = new Set([...ids, ...doomed.flatMap(({ theirs }) => theirs ?? [])]);

  db.transaction((tx) => {
    deleteSessionRows(tx, ids);
    // Stamped with `now`, not with the session's own `lastAt`: the question
    // the indexer asks later is "has this transcript been written to since we
    // swept it", and the sweep is what has to be dated for that to work.
    tx.insert(sweptSessions)
      .values([...tombstones].map((id) => ({ id, sweptAt: now })))
      .onConflictDoUpdate({ target: sweptSessions.id, set: { sweptAt: now } })
      .run();
  });
  return ids;
}

/** The settings key, named once so the UI, the boot sweep and the PATCH hook
 * cannot drift apart on a string literal. */
export const RETENTION_KEY = 'delete_sessions_older_than_days';
