import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { sessions, sessionStats } from '../src/db/schema.js';
import type { DriverHistory, ResponseUsage } from '../src/providers/types.js';
import { STATS_LIVE_RECOMPUTE_TURNS } from '../src/stats/constants.js';
import { KeptSessionStats, type KeptStatsOptions } from '../src/stats/keptStats.js';
import { rollupOfRows, takenCost } from '../src/stats/taken.js';
import { timelineOfRows } from '../src/stats/takenTimeline.js';
import type { ChatMessage } from '../src/types.js';
import { ProviderConversations } from '../src/conversation/provider.js';
import { openTmpDb } from './tmp.js';

const at = (second: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString();
const row = (role: ChatMessage['role'], second: number, more: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: `${role}${second}`, role, timestamp: at(second), ...more });
const call = (id: string, second: number, action: ChatMessage['action'], toolName = id) =>
  row('tool_use', second, { toolUseId: id, toolName, action });
const result = (id: string, second: number, more: Partial<ChatMessage> = {}) => row('tool_result', second, { toolUseId: id, ...more });

const response = (more: Partial<ResponseUsage> = {}): ResponseUsage => ({
  id: 'r', by: 'session', turn: 't', at: at(1), model: 'm',
  tokens: { input: 1, cachedInput: 10, cacheWrite: 100, output: 1000, reasoning: 7 }, cost: { usd: 1, estimated: true }, ...more,
});

describe('the time in a conversation a provider keeps', () => {
  it('is the model’s, the tools’ or the user’s, each second once', () => {
    const rollup = rollupOfRows([
      row('user', 0), row('thinking', 3),
      // Two at once: the second began before the first was over.
      call('sh', 4, { kind: 'shell' }), result('sh', 14, { text: 'four' }),
      call('docs', 5, { kind: 'mcp', server: 'docs', tool: 'find' }), result('docs', 8, { isError: true }),
      call('ask', 16, { kind: 'question' }), result('ask', 46), row('assistant', 50),
      // An hour later. Nobody worked in it.
      row('user', 3650), row('assistant', 3652),
    ], null, [{ toolUseId: 'sh', agentToolUseId: null, toolName: 'x', shownAt: 0, answeredAt: 6000, outcome: 'allowed' }]);
    expect(rollup).toMatchObject({
      apiMs: 12_000, localToolMs: 4000, mcpMs: 3000, humanWaitMs: 36_000, toolCalls: 2, toolErrors: 1, turns: 2,
      toolBreakdown: { sh: { calls: 1, ms: 4000, resultChars: 4 }, mcp__docs__find: { errors: 1 } },
      humanBreakdown: { AskUserQuestion: { calls: 1, ms: 30_000 } }, permissionBreakdown: { sh: { calls: 1 } },
    });
  });
});

describe('what the answers took', () => {
  it('is the session’s own apart from its agents’, by their models', () => {
    const rollup = rollupOfRows([], [response(), response({ by: 'subagent', model: 'n' }), response({ by: 'reviewer', model: 'n' })], []);
    expect(rollup).toMatchObject({
      turns: 1, inputTokens: 1, cacheReadTokens: 10, cacheCreationTokens: 100, outputTokens: 1000, thinkingTokens: 7,
      subagentTokens: 2222, subagentUsage: { n: { input: 2, output: 2000 } },
    });
  });

  it('costs what is known, and says how much is not', () => {
    expect(takenCost([response(), response({ cost: { usd: 2, estimated: false } }), response({ by: 'subagent' }), response({ cost: null })]))
      .toEqual({ main: 3, subagents: 1, estimated: 2, priced: 3, unpriced: 1 });
    expect(takenCost(null)).toBeNull();
  });
});

describe('KeptSessionStats', () => {
  const PROFILE = 2;
  const OTHER_PROFILE = 3;
  function stage() {
    const db = openTmpDb('orbital-kept-stats-');
    db.insert(sessions).values({ id: 's', projectDir: '', title: '', cwd: '/', source: 'web', provider: 'x', providerSessionId: 'thread', claudeDirId: PROFILE }).run();
    const s = { reads: 0, taken: 1, gone: false, onRead: () => {} };
    const history: DriverHistory = {
      page: async () => { s.reads++; s.onRead(); return s.gone ? { rows: [], before: null, gone: true } : { rows: [row('user', 0)], before: null }; },
      usage: async () => Array.from({ length: s.taken }, () => response()),
    };
    const written: string[] = [];
    const on = new Set(['x']);
    let time = 0;
    const clock = { now: 1000 };
    // An hour between two readings: none is taken from what is held.
    const conversations = new ProviderConversations(
      (id) => (db.select().from(sessions).where(eq(sessions.id, id)).get() ? { history, providerSessionId: 'thread' } : null), () => (time += 3_600_000),
    );
    const opts: KeptStatsOptions = {
      now: () => clock.now,
      db, providers: () => [...on], onStats: (id) => { written.push(id); },
      keeps: (id) => conversations.keeps(id), read: (id) => conversations.kept(id, { uncut: true }),
    };
    const stats = new KeptSessionStats(opts);
    const stored = () => db.select().from(sessionStats).where(eq(sessionStats.sessionId, 's')).get();
    return { db, s, stats, written, stored, on, clock, again: () => new KeptSessionStats(opts) };
  }

  it('reads once more, and only once, where the session went on while it was read', async () => {
    const { s, stats, stored } = stage();
    const first = stats.recompute('s');
    s.taken = 3;
    await Promise.all([first, stats.recompute('s'), stats.recompute('s')]);
    expect(s.reads).toBe(2);
    expect(stored()).toMatchObject({ turns: 3, takenCost: { main: 3 } });
  });

  it('is read after every turn while it is short, then on the cadence, and when somebody asks', async () => {
    const { s, stats } = stage();
    await stats.turnEnded('s');
    await stats.turnEnded('s');
    expect(s.reads).toBe(2);
    s.taken = STATS_LIVE_RECOMPUTE_TURNS;
    await stats.turnEnded('s');
    for (let i = 1; i < STATS_LIVE_RECOMPUTE_TURNS; i++) await stats.turnEnded('s');
    expect(s.reads).toBe(3);
    await stats.turnEnded('s');
    expect(s.reads).toBe(4);
    await stats.catchUp('s');
    expect(s.reads).toBe(4);
    await stats.turnEnded('s');
    await stats.catchUp('s');
    expect(s.reads).toBe(5);
  });

  it('fills in what is missing or old, and nothing else', async () => {
    const { db, s, stats, written } = stage();
    await stats.fill();
    await stats.fill();
    expect(s.reads).toBe(1);
    db.update(sessionStats).set({ statsVersion: 0 }).run();
    await stats.fill();
    expect(written).toEqual(['s', 's']);
  });

  it('counts after a restart what came after the last count, and reads nothing else', async () => {
    const { db, s, stats, stored, clock, again } = stage();
    const didSomethingAt = (lastAt: number) => db.update(sessions).set({ lastAt }).run();
    didSomethingAt(900);
    await stats.recompute('s');
    await again().fill();
    expect(s.reads).toBe(1);
    didSomethingAt(1500);
    Object.assign(clock, { now: 2000 });
    s.taken = 2;
    const next = again();
    await Promise.all([next.fill(), next.fill()]);
    expect(s.reads).toBe(2);
    expect(stored()).toMatchObject({ turns: 2 });
    // One the provider has nothing of is asked about once, and again where its profile is back.
    Object.assign(s, { gone: true });
    didSomethingAt(3000);
    Object.assign(clock, { now: 4000 });
    const later = again();
    await later.fill();
    await later.fill();
    await later.fill(OTHER_PROFILE);
    expect(s.reads).toBe(3);
    expect(stored()).toMatchObject({ turns: 2, countedAt: 2000 });
    Object.assign(s, { gone: false, taken: 3 });
    await later.fill(PROFILE);
    await later.fill(PROFILE);
    expect(s.reads).toBe(4);
    expect(stored()).toMatchObject({ turns: 3, countedAt: 4000 });
  });

  it('stops filling in once the provider is switched off', async () => {
    const { db, s, stats, on } = stage();
    db.insert(sessions).values({ id: 't', projectDir: '', title: '', cwd: '/', source: 'web', provider: 'x', providerSessionId: 'other' }).run();
    s.onRead = () => on.clear();
    await stats.fill();
    expect(s.reads).toBe(1);
  });

  it('keeps what was counted of a conversation the provider has nothing of any more', async () => {
    const { s, stats, stored } = stage();
    await stats.recompute('s');
    Object.assign(s, { gone: true, taken: 0 });
    await stats.recompute('s');
    expect(s.reads).toBe(2);
    expect(stored()).toMatchObject({ turns: 1 });
  });

  it('writes nothing for a session deleted, or a database closed, while it was read', async () => {
    const { db, stats, written } = stage();
    const reading = stats.recompute('s');
    db.delete(sessions).run();
    await reading;
    const other = stage();
    const closing = other.stats.recompute('s');
    other.stats.close();
    await closing;
    expect([...written, ...other.written]).toEqual([]);
  });
});

describe('the messages of a conversation a provider keeps', () => {
  const taking = (id: string, second: number, more: Partial<ResponseUsage> = {}) => response({ id, at: at(second), ...more });

  it('have the answers, the calls and the agents that were theirs, and add up to what all of it cost', () => {
    const timeline = timelineOfRows({
      turns: new Set(['t1', 't2']),
      rows: [
        row('user', 0, { uuid: 'one', text: '\nDo it\nnow' }), row('thinking', 3),
        // Two of one answer: the second is out after the first has its result.
        call('sh', 4, { kind: 'shell' }), result('sh', 6), call('spawn', 5, { kind: 'subagent', description: 'reader', agentId: 'a' }), result('spawn', 5),
        call('wait', 9, { kind: 'other', waitsFor: 'subagent' }), result('wait', 20), row('compaction', 21), row('assistant', 24),
        // The harness's own words, then the user's.
        row('user', 30, { uuid: 'harness', text: 'Next step' }), row('assistant', 31),
        row('user', 100, { uuid: 'two', text: 'And this' }), row('assistant', 104),
      ],
      responses: [
        taking('r1', 4, { turn: 't1' }), taking('a1', 7, { by: 'subagent', agent: 'a', turn: 'x' }), taking('r2', 9, { turn: 't1' }), taking('a2', 19, { by: 'subagent', agent: 'a', turn: 'x' }),
        taking('g', 19, { by: 'reviewer', agent: 'g', turn: 'y' }), taking('r3', 24, { turn: 't1' }), taking('r4', 31, { turn: 't1' }),
        // A turn that was taken back since, with an agent of its own.
        taking('gone', 50, { turn: 't0' }), taking('gone-too', 51, { by: 'reviewer', agent: 'h', turn: 'z' }), taking('r5', 104, { turn: 't2' }),
      ],
    }, [], new Set(['harness']));
    expect(timeline.messages.map(({ uuid, text, cost, compactions, turns }) => ({ uuid, text, cost, compactions, turns: turns.map((t) => [t.requestId, t.cost, t.tools.map((tool) => tool.useId)]) }))).toEqual([
      { uuid: 'one', text: 'Do it', cost: 7, compactions: 1, turns: [['r1', 3, ['sh', 'spawn']], ['r2', 2, ['wait']], ['r3', 1, []], ['r4', 1, []]] },
      { uuid: 'two', text: 'And this', cost: 1, compactions: 0, turns: [['r5', 1, []]] },
    ]);
    expect(timeline.messages[0]).toMatchObject({ localToolMs: 2000, subagentMs: 11_000, contextTokens: 111 });
    expect(timeline.subagents).toEqual([{ useId: 'spawn', description: 'reader', agentType: '', ms: 14_000, cost: 2 }]);
    expect(timeline.offMessageCost).toBe(2);
  });

  it('are there with their times where nobody wrote down what they took', () => {
    const { messages } = timelineOfRows({ turns: null, responses: null, rows: [row('user', 0, { text: 'x' }), row('assistant', 4)] }, []);
    expect(messages).toMatchObject([{ apiMs: 4000, cost: 0, turns: [{ apiMs: 4000 }] }]);
  });
});
