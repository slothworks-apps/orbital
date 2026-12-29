import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { sessions, sessionStats } from '../src/db/schema.js';
import type { DriverHistory, ResponseUsage } from '../src/providers/types.js';
import { KeptSessionStats } from '../src/stats/keptStats.js';
import { rollupOfRows, takenCost } from '../src/stats/taken.js';
import type { ChatMessage } from '../src/types.js';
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
  function stage() {
    const db = openTmpDb('orbital-kept-stats-');
    db.insert(sessions).values({ id: 's', projectDir: '', title: '', cwd: '/', source: 'web', provider: 'x', providerSessionId: 'thread' }).run();
    const s = { reads: 0, taken: 1 };
    const history: DriverHistory = {
      page: async () => { s.reads++; return { rows: [row('user', 0)], before: null }; },
      usage: async () => Array.from({ length: s.taken }, () => response()),
    };
    const written: string[] = [];
    const stats = new KeptSessionStats({
      db, providers: () => ['x'], onStats: (id) => written.push(id),
      sourceOf: (id) => (db.select().from(sessions).where(eq(sessions.id, id)).get() ? { history, providerSessionId: 'thread' } : null),
    });
    const stored = () => db.select().from(sessionStats).where(eq(sessionStats.sessionId, 's')).get();
    return { db, s, stats, written, stored };
  }

  it('reads once more, and only once, where the session went on while it was read', async () => {
    const { s, stats, stored } = stage();
    const first = stats.recompute('s');
    s.taken = 3;
    await Promise.all([first, stats.recompute('s'), stats.recompute('s')]);
    expect(s.reads).toBe(2);
    expect(stored()).toMatchObject({ turns: 3, takenCost: { main: 3 } });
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
