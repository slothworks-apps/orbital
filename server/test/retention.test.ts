import { describe, it, expect } from 'vitest';
import { sessions, sessionSetups, sessionTags, tags } from '../src/db/schema.js';
import {
  countSweepable,
  parseRetentionDays,
  RETENTION_NEVER,
  retentionCutoff,
  sweepSessions,
} from '../src/retention.js';
import { indexProviderSessions } from '../src/indexer/providerSessions.js';
import type { TerminalSession } from '../src/providers/types.js';
import { openTmpDb } from './tmp.js';

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

describe('parseRetentionDays', () => {
  it('reads the presets as day counts', () => {
    expect(parseRetentionDays('30')).toBe(30);
    expect(parseRetentionDays('90')).toBe(90);
    expect(parseRetentionDays('365')).toBe(365);
  });

  // The off switch has to be reachable and has to stick: this is the only
  // destructive setting in the dialog.
  it('disarms on the "never" sentinel', () => {
    expect(parseRetentionDays(RETENTION_NEVER)).toBeNull();
  });

  /**
   * Everything unreadable disarms rather than falling back to a default. For
   * a setting that deletes, "I could not parse this" must never mean "assume
   * 30 days" — a hand-edited or half-migrated row would then start deleting.
   */
  it('disarms on anything that is not a positive integer', () => {
    for (const raw of ['', '   ', '0', '-30', '30.5', '1e3', 'thirty', 'null', undefined, null]) {
      expect(parseRetentionDays(raw)).toBeNull();
    }
  });
});

describe('retentionCutoff', () => {
  it('is null while the setting is off, so nothing downstream can run', () => {
    expect(retentionCutoff(null, NOW)).toBeNull();
  });

  it('counts back whole days from now', () => {
    expect(retentionCutoff(30, NOW)).toBe(NOW - 30 * DAY);
  });
});

function makeDb() {
  const db = openTmpDb('retention');
  db.insert(tags).values({ id: 10, name: 'work', hue: 210 }).run();
  db.insert(sessions)
    .values([
      // Old enough, nothing protecting it.
      { id: 'old', projectDir: 'p', lastAt: NOW - 100 * DAY },
      // Old, but the user pinned it.
      { id: 'pinned', projectDir: 'p', lastAt: NOW - 100 * DAY, pinnedAt: NOW - 50 * DAY },
      // Old, but this server still owns it.
      { id: 'owned', projectDir: 'p', lastAt: NOW - 100 * DAY, runnerStatus: 'working' },
      // Old, but never dated — there is nothing to compare.
      { id: 'undated', projectDir: 'p', lastAt: null },
      // Inside the window.
      { id: 'recent', projectDir: 'p', lastAt: NOW - 2 * DAY },
      // Exactly on the cutoff: kept, because the predicate is strict.
      { id: 'boundary', projectDir: 'p', lastAt: NOW - 30 * DAY },
    ])
    .run();
  db.insert(sessionTags)
    .values([
      { sessionId: 'old', tagId: 10, origin: 'manual' },
      { sessionId: 'recent', tagId: 10, origin: 'manual' },
    ])
    .run();
  return db;
}

describe('sweeping', () => {
  const cutoff = retentionCutoff(30, NOW);

  it('counts exactly what it would delete', () => {
    const db = makeDb();
    expect(countSweepable(db, cutoff)).toBe(1);
    expect(sweepSessions(db, cutoff, NOW)).toEqual(['old']);
    // And the count is honest afterwards: nothing left to take.
    expect(countSweepable(db, cutoff)).toBe(0);
  });

  it('deletes nothing at all while the setting is off', () => {
    const db = makeDb();
    expect(countSweepable(db, null)).toBe(0);
    expect(sweepSessions(db, null, NOW)).toEqual([]);
    expect(db.select().from(sessions).all()).toHaveLength(6);
  });

  it('spares pinned, runner-owned, undated, recent and boundary sessions', () => {
    const db = makeDb();
    sweepSessions(db, cutoff, NOW);
    const left = db
      .select({ id: sessions.id })
      .from(sessions)
      .all()
      .map((r) => r.id)
      .sort();
    expect(left).toEqual(['boundary', 'owned', 'pinned', 'recent', 'undated']);
  });

  /**
   * `session_tags` has no foreign key, so a delete that forgot it would leave
   * rows `effectiveTagIds` keeps resolving for sessions that no longer exist.
   */
  it('takes the session tags with it, and only those', () => {
    const db = makeDb();
    sweepSessions(db, cutoff, NOW);
    const left = db
      .select({ sessionId: sessionTags.sessionId })
      .from(sessionTags)
      .all()
      .map((r) => r.sessionId);
    expect(left).toEqual(['recent']);
  });

  /** A session not started yet has its first prompt only in its setup row; one that started is a session like any. */
  it('spares a session whose worktree setup has not started it, and takes its setup row with a started one', () => {
    const db = makeDb();
    const setup = (sessionId: string, phase: 'failed' | 'ready') => ({
      sessionId, phase, step: 3, repoRoot: '/repo', launch: { cwd: '/repo', base: 'main', permissionMode: 'default' }, startedAt: 0,
    });
    db.insert(sessions).values([
      { id: 'not-started', projectDir: 'p', lastAt: NOW - 100 * DAY },
      { id: 'started', projectDir: 'p', lastAt: NOW - 100 * DAY },
    ]).run();
    db.insert(sessionSetups).values([setup('not-started', 'failed'), setup('started', 'ready')]).run();
    expect(countSweepable(db, cutoff)).toBe(2);
    expect(sweepSessions(db, cutoff, NOW).sort()).toEqual(['old', 'started']);
    expect(db.select({ id: sessionSetups.sessionId }).from(sessionSetups).all()).toEqual([{ id: 'not-started' }]);
  });
});

describe('a swept session of another provider', () => {
  const PROFILE = { provider: 'other', claudeDirId: 2, isConfigured: () => true };
  const found = (id: string, at: number): TerminalSession => ({
    providerSessionId: id, name: null, firstPrompt: 'hi', cwd: '/p', model: null, headless: false,
    createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(), state: 'closed', written: null,
  });

  it('stays away when Orbital started it under an id of its own, until it goes on', async () => {
    const db = openTmpDb('swept-other');
    const old = NOW - 40 * DAY;
    db.insert(sessions).values({ id: 'ours', projectDir: '', cwd: '/p', source: 'web', provider: 'other', providerSessionId: 'thread', claudeDirId: 2, lastAt: old }).run();
    expect(sweepSessions(db, NOW - 30 * DAY, NOW)).toEqual(['ours']);
    expect(await indexProviderSessions(db, [found('thread', old)], PROFILE)).toEqual(new Map());
    expect(await indexProviderSessions(db, [found('thread', NOW + DAY)], PROFILE)).toEqual(new Map([['thread', 'thread']]));
  });

  it('lets others work between the first of many and the last, and writes nothing once it is called off', async () => {
    const db = openTmpDb('many-other');
    const many = Array.from({ length: 1000 }, (_, i) => found(`t${i}`, NOW));
    const called = new AbortController();
    const indexing = indexProviderSessions(db, many, { ...PROFILE, signal: called.signal });
    called.abort();
    const { size } = await indexing;
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(many.length);
    expect(db.select().from(sessions).all()).toHaveLength(size);
    expect((await indexProviderSessions(db, many, PROFILE)).size).toBe(many.length);
  });
});
