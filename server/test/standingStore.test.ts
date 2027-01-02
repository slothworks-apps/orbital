import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { withDefaults } from '@orbital/shared/standing';
import { sessions } from '../src/db/schema.js';
import { sweepSessions } from '../src/retention.js';
import { StandingStore } from '../src/standing/store.js';
import { openTmpDb } from './tmp.js';

const draft = withDefaults({
  name: 'Feedback', mission: 'Read it.', cwd: '/work', claudeDirId: 2, model: 'opus',
  wakes: [{ kind: 'every', minutes: 60 }, { kind: 'manual' }], hours: { from: '22:00', to: '07:00' }, may: ['mcp__db__query'], notify: false,
});

function made() {
  const db = openTmpDb('standing');
  const store = new StandingStore(db);
  return { db, store, agent: store.create(draft, 10) };
}

describe('StandingStore', () => {
  it('gives an agent back as it went in, and changes the draft alone', () => {
    const { store, agent } = made();
    expect(store.agent(agent.id)).toEqual({ ...draft, id: agent.id, createdAt: 10, updatedAt: 10, openedAt: 10, notes: '', pausedAt: null });
    store.setNotes(agent.id, 'seen: 12');
    store.setPaused(agent.id, true, 15);
    expect(store.update(agent.id, { ...draft, name: 'Other', hours: null }, 20)).toMatchObject({ name: 'Other', hours: null, notes: 'seen: 12', pausedAt: 15, createdAt: 10, updatedAt: 20 });
    expect(store.agents()).toHaveLength(1);
  });

  it('keeps rounds and results newest first, pages them, and knows a round by its session', () => {
    const { store, agent } = made();
    const ids = [1, 2, 3].map((n) => store.beginRound(agent.id, `s${n}`, 'mac', n * 100).id);
    store.endRound(ids[0], 'nothing', 'nothing new', 110);
    const result = store.addResult(ids[1], { title: 'PR #1', text: 'Fixed.', url: 'https://x/1' }, 210);
    expect(store.rounds(agent.id).map((r) => r.id)).toEqual([...ids].reverse());
    expect(store.rounds(agent.id, { before: 300, limit: 1 }).map((r) => r.id)).toEqual([ids[1]]);
    expect(store.roundOf('s2')?.id).toBe(ids[1]);
    expect(store.openRounds().map((r) => r.id)).toEqual([ids[1], ids[2]]);
    expect(store.results(agent.id, { open: true })).toEqual([result]);
    store.seen(result.id, 220);
    expect(store.results(agent.id, { open: true })).toEqual([]);
    expect(store.results(agent.id)).toMatchObject([{ seenAt: 220 }]);
  });

  it('goes with everything it left', () => {
    const { store, agent } = made();
    const round = store.beginRound(agent.id, 's1', 'mac', 100);
    store.addResult(round.id, { title: 'x', text: '', url: null }, 110);
    store.delete(agent.id);
    expect([store.agents(), store.openRounds(), store.results(agent.id)]).toEqual([[], [], []]);
  });

  it('the retention sweep takes an old round\'s conversation and keeps its record', () => {
    const { db, store, agent } = made();
    const round = store.beginRound(agent.id, 's1', 'mac', 100);
    store.endRound(round.id, 'left', 'one fix', 200);
    store.addResult(round.id, { title: 'PR #1', text: '', url: null }, 150);
    db.insert(sessions).values({ id: 's1', projectDir: 'p', lastAt: 200, purpose: 'standing_round', endedAt: 200 }).run();
    expect(sweepSessions(db, 1000, 2000)).toEqual(['s1']);
    expect(db.select().from(sessions).where(eq(sessions.id, 's1')).all()).toEqual([]);
    expect(store.rounds(agent.id)).toMatchObject([{ words: 'one fix' }]);
    expect(store.results(agent.id)).toHaveLength(1);
  });
});
