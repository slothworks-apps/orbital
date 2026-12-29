import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { refOf, type ConversationSource } from '../conversation/provider.js';
import type { OrbitalDb } from '../db/database.js';
import { sessions, sessionStats } from '../db/schema.js';
import type { ChatMessage } from '../types.js';
import { STATS_VERSION } from './constants.js';
import { readPermissionWaits, upsertSessionStats, type SessionStatsWritten } from './store.js';
import { rollupOfRows, takenCost } from './taken.js';

/** How many turns of a conversation one question asks for. */
const PAGE_TURNS = 50;

export interface KeptStatsOptions {
  db: OrbitalDb;
  /** Null for a session whose conversation is in a file: the indexer and `LiveSessionStats` write its stats. */
  sourceOf: (sessionId: string) => ConversationSource | null;
  /** The providers whose conversations can be asked for now. */
  providers: () => string[];
  onStats?: SessionStatsWritten;
  /** The whole conversation, oldest first, as it was read for the stats. */
  onRead?: (sessionId: string, rows: readonly ChatMessage[]) => void;
}

/**
 * Writes the stored stats of the sessions whose provider keeps the
 * conversation, which no transcript file and so no index pass covers: after
 * every turn that took something, and when the session ends. Each time from
 * the whole conversation, as for a transcript, so that what is stored never
 * drifts from what the provider has.
 */
export class KeptSessionStats {
  /** The sessions being read, and whether one went on meanwhile. */
  private readonly reading = new Map<string, { again: boolean; done: Promise<void> }>();
  private closed = false;

  constructor(private readonly opts: KeptStatsOptions) {}

  /** Never rejects. Resolves at once for a session that is not this one's to write. */
  recompute(sessionId: string): Promise<void> {
    const under = this.reading.get(sessionId);
    if (under) {
      under.again = true;
      return under.done;
    }
    if (this.closed || !this.opts.sourceOf(sessionId)) return Promise.resolve();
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

  /** Writes what is missing or was counted by an older Orbital, one session after another. */
  async fill(): Promise<void> {
    const { db } = this.opts;
    const stale = db.select({ id: sessions.id }).from(sessions)
      .leftJoin(sessionStats, eq(sessionStats.sessionId, sessions.id))
      .where(and(
        inArray(sessions.provider, this.opts.providers()),
        or(isNull(sessionStats.sessionId), ne(sessionStats.statsVersion, STATS_VERSION)),
      ))
      .all();
    for (const { id } of stale) {
      if (this.closed) return;
      await this.recompute(id);
    }
  }

  /** The database closes: what is still being read is not written. */
  close(): void {
    this.closed = true;
  }

  private async write(sessionId: string): Promise<void> {
    const source = this.opts.sourceOf(sessionId);
    const of = refOf(sessionId, source);
    if (!source || !of) return;
    const { history } = source;
    let rows: ChatMessage[] = [];
    for (let before: string | undefined; ;) {
      const page = await history.page(of, { ...(before !== undefined ? { before } : {}), turns: PAGE_TURNS });
      rows = [...page.rows, ...rows];
      if (page.before === null || page.before === before) break;
      before = page.before;
    }
    const responses = await history.usage?.(of) ?? null;
    // Closed, or deleted, while it was read.
    if (this.closed || !this.opts.sourceOf(sessionId)) return;
    this.opts.onRead?.(sessionId, rows);
    const rollup = rollupOfRows(rows, responses, readPermissionWaits(this.opts.db, sessionId));
    upsertSessionStats(this.opts.db, sessionId, rollup, this.opts.onStats, takenCost(responses));
  }
}
