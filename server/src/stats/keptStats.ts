import { and, eq, gt, inArray, isNull, ne, or } from 'drizzle-orm';
import type { OrbitalDb } from '../db/database.js';
import { sessions, sessionStats } from '../db/schema.js';
import type { ChatMessage } from '../types.js';
import { STATS_LIVE_RECOMPUTE_TURNS, STATS_VERSION } from './constants.js';
import { readPermissionWaits, upsertSessionStats, type SessionStatsWritten } from './store.js';
import { rollupOfRows, takenCost } from './taken.js';
import type { KeptConversation } from './takenTimeline.js';

export interface KeptStatsOptions {
  db: OrbitalDb;
  /** False for a session whose conversation is in a file: the indexer and `LiveSessionStats` write its stats. */
  keeps: (sessionId: string) => boolean;
  /**
   * The whole of a conversation, what a pending rewind would cut included.
   * Null for a session that is not there, or whose conversation is in a file.
   */
  read: (sessionId: string) => Promise<KeptConversation | null>;
  /** The providers whose conversations can be asked for now. */
  providers: () => string[];
  now?: () => number;
  onStats?: SessionStatsWritten;
  /** The whole conversation, oldest first, as it was read for the stats. */
  onRead?: (sessionId: string, rows: readonly ChatMessage[]) => void;
}

/**
 * Writes the stored stats of the sessions whose provider keeps the
 * conversation, which no transcript file and so no index pass covers. Each
 * time from the whole conversation, as for a transcript, so that what is
 * stored never drifts from what the provider has. That costs the more the
 * longer the conversation is, so a long one is read every
 * `STATS_LIVE_RECOMPUTE_TURNS` turns (`turnEnded`), when it ends, and when
 * somebody looks at its stats (`catchUp`).
 */
export class KeptSessionStats {
  /** The sessions being read, and whether one went on meanwhile. */
  private readonly reading = new Map<string, { again: boolean; done: Promise<void> }>();
  /** The turns since a session was last counted. */
  private readonly uncounted = new Map<string, number>();
  /** The sessions that had at least the cadence's turns when they were last counted: a shorter one is read after each. */
  private readonly long = new Set<string>();
  /** Those the provider had nothing of when it was last asked, which a filling does not ask about again (`fill`). */
  private readonly gone = new Set<string>();
  private filling: Promise<void> = Promise.resolve();
  private closed = false;

  private readonly now: () => number;

  constructor(private readonly opts: KeptStatsOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** A turn is over and all of it can be read. Resolves once it is counted, or left for later. Never rejects. */
  async turnEnded(sessionId: string): Promise<void> {
    if (!this.opts.keeps(sessionId)) return;
    const turns = (this.uncounted.get(sessionId) ?? 0) + 1;
    this.uncounted.set(sessionId, turns);
    if (!this.long.has(sessionId) || turns >= STATS_LIVE_RECOMPUTE_TURNS) await this.recompute(sessionId);
  }

  /** Counts the turns the cadence left for later. Never rejects. */
  async catchUp(sessionId: string): Promise<void> {
    if ((this.uncounted.get(sessionId) ?? 0) > 0) await this.recompute(sessionId);
  }

  /** The session is over: its final stats are written and its cadence forgotten. */
  async ended(sessionId: string): Promise<void> {
    await this.recompute(sessionId);
    this.uncounted.delete(sessionId);
    this.long.delete(sessionId);
  }

  /** Never rejects. Resolves at once for a session that is not this one's to write. */
  recompute(sessionId: string): Promise<void> {
    const under = this.reading.get(sessionId);
    if (under) {
      under.again = true;
      return under.done;
    }
    if (this.closed || !this.opts.keeps(sessionId)) return Promise.resolve();
    const state = { again: false, done: Promise.resolve() };
    state.done = (async () => {
      try {
        do {
          state.again = false;
          await this.write(sessionId);
        } while (state.again && !this.closed);
      } catch (err) {
        if (!this.closed) console.warn(`orbital: failed to compute stats for ${sessionId}:`, err);
      } finally {
        this.reading.delete(sessionId);
      }
    })();
    this.reading.set(sessionId, state);
    return state.done;
  }

  /**
   * Writes what is missing, was counted by an older Orbital, or lacks what
   * came since: turns the cadence left for later when the server stopped, and
   * those somebody had in a terminal without it. One session after another,
   * and one filling after another: the next one finds what the last has done.
   *
   * A conversation the provider had nothing of is left out, as nothing of it
   * is stored as current and every filling would ask about it. `claudeDirId`:
   * that profile was listed, so those of its sessions may be back.
   */
  fill(claudeDirId?: number): Promise<void> {
    const filled = this.filling.then(() => this.fillOnce(claudeDirId));
    this.filling = filled.catch(() => {});
    return filled;
  }

  private async fillOnce(claudeDirId?: number): Promise<void> {
    if (this.closed) return;
    const { db } = this.opts;
    if (claudeDirId !== undefined && this.gone.size > 0) {
      for (const { id } of db.select({ id: sessions.id }).from(sessions).where(eq(sessions.claudeDirId, claudeDirId)).all()) this.gone.delete(id);
    }
    const stale = db.select({ id: sessions.id, provider: sessions.provider }).from(sessions)
      .leftJoin(sessionStats, eq(sessionStats.sessionId, sessions.id))
      .where(and(
        inArray(sessions.provider, this.opts.providers()),
        or(
          isNull(sessionStats.sessionId), ne(sessionStats.statsVersion, STATS_VERSION),
          isNull(sessionStats.countedAt), gt(sessions.lastAt, sessionStats.countedAt),
        ),
      ))
      .all();
    for (const { id, provider } of stale) {
      if (this.closed) return;
      // Switched off meanwhile: asking would start its program again.
      if (!this.gone.has(id) && this.opts.providers().includes(provider)) await this.recompute(id);
    }
  }

  /** The database closes: what is still being read is not written. */
  close(): void {
    this.closed = true;
  }

  private async write(sessionId: string): Promise<void> {
    const counted = this.uncounted.get(sessionId) ?? 0;
    const countedAt = this.now();
    const kept = await this.opts.read(sessionId);
    // Closed, or deleted, while it was read.
    if (!kept || this.closed || !this.opts.keeps(sessionId)) return;
    if (kept.gone) {
      this.gone.add(sessionId);
      this.uncounted.delete(sessionId);
      // What was counted while it was there is all there is to know of it, and
      // stays as old as it is: it is counted again where the conversation is back.
      if (this.opts.db.select({ id: sessionStats.sessionId }).from(sessionStats).where(eq(sessionStats.sessionId, sessionId)).get()) return;
    } else {
      this.gone.delete(sessionId);
      this.opts.onRead?.(sessionId, kept.rows);
    }
    const rollup = rollupOfRows(kept.rows, kept.responses, readPermissionWaits(this.opts.db, sessionId));
    upsertSessionStats(this.opts.db, sessionId, rollup, this.opts.onStats, takenCost(kept.responses), kept.gone ? null : countedAt);
    this.uncounted.set(sessionId, Math.max(0, (this.uncounted.get(sessionId) ?? 0) - counted));
    if (rollup.turns >= STATS_LIVE_RECOMPUTE_TURNS) this.long.add(sessionId);
    else this.long.delete(sessionId);
  }
}
