import { describe, it, expect } from 'vitest';
import { computeStats, toolLabel } from '../src/stats/compute.js';
import { buildTimeline, promptExcerpt } from '../src/stats/messages.js';
import { costOf, costOfSubagentUsage } from '../src/stats/pricing.js';
import { MESSAGE_EXCERPT_MAX_CHARS, TOOL_LABEL_MAX_CHARS } from '../src/stats/constants.js';
import type { SubagentMeta } from '../src/stats/transcript.js';
import type { TranscriptEntry } from '../src/transcript/parser.js';

const MODEL = 'claude-sonnet-5';
const T0 = Date.parse('2026-12-21T10:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();

interface UsageParts { input?: number; output?: number; cacheRead?: number; create5m?: number; create1h?: number }

function usage(p: UsageParts) {
  return {
    input_tokens: p.input ?? 0,
    output_tokens: p.output ?? 0,
    cache_read_input_tokens: p.cacheRead ?? 0,
    cache_creation_input_tokens: (p.create5m ?? 0) + (p.create1h ?? 0),
    cache_creation: { ephemeral_5m_input_tokens: p.create5m ?? 0, ephemeral_1h_input_tokens: p.create1h ?? 0 },
  };
}

function prompt(ms: number, uuid: string, content: unknown = 'do it', parentUuid?: string | null): TranscriptEntry {
  return {
    type: 'user', uuid, timestamp: at(ms), message: { role: 'user', content },
    ...(parentUuid !== undefined ? { parentUuid } : {}),
  } as TranscriptEntry;
}

function turn(opts: {
  at: number; uuid: string; requestId: string; parentUuid?: string; usage?: UsageParts;
  content?: Array<Record<string, unknown>>; sidechain?: boolean; agentId?: string; model?: string;
}): TranscriptEntry {
  return {
    type: 'assistant', uuid: opts.uuid, timestamp: at(opts.at), requestId: opts.requestId,
    ...(opts.parentUuid !== undefined ? { parentUuid: opts.parentUuid } : {}),
    ...(opts.sidechain ? { isSidechain: true } : {}),
    ...(opts.agentId ? { agentId: opts.agentId } : {}),
    message: {
      role: 'assistant',
      model: opts.model ?? MODEL,
      content: opts.content ?? [{ type: 'text', text: 'ok' }],
      usage: usage(opts.usage ?? { input: 100, output: 10 }),
    },
  };
}

function result(ms: number, uuid: string, useId: string, parentUuid?: string): TranscriptEntry {
  return {
    type: 'user', uuid, timestamp: at(ms),
    ...(parentUuid !== undefined ? { parentUuid } : {}),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: useId, content: 'ok' }] },
    toolUseResult: 'ok',
  };
}

const use = (id: string, name: string, input: unknown = {}) => ({ type: 'tool_use', id, name, input });

function timeline(entries: TranscriptEntry[], metas: Map<string, SubagentMeta> = new Map()) {
  const stats = computeStats(entries);
  return { stats, ...buildTimeline(stats, MODEL, metas) };
}

/** What the session page's tile shows for the same pass. */
function passTotal(stats: ReturnType<typeof computeStats>): number {
  return costOf(stats.rollup, MODEL).total + costOfSubagentUsage(stats.rollup.subagentUsage);
}

describe('buildTimeline — grouping', () => {
  it('puts turns before the first prompt in one leading group without text', () => {
    const { messages } = timeline([
      turn({ at: 1_000, uuid: 'a0', requestId: 'r0' }),
      turn({ at: 2_000, uuid: 'a1', requestId: 'r1' }),
      prompt(3_000, 'p1'),
      turn({ at: 4_000, uuid: 'a2', requestId: 'r2' }),
    ]);
    expect(messages.map((m) => [m.kind, m.uuid, m.text, m.turns.length])).toEqual([
      ['leading', '', '', 2],
      ['prompt', 'p1', 'do it', 1],
    ]);
    expect(messages[0].at).toBe(T0 + 1_000);
    expect(messages[1].at).toBe(T0 + 3_000);
  });

  it('keeps the turns after a harness message with the user\'s message before it', () => {
    const stats = computeStats([
      prompt(0, 'p1', 'ship it'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1' }),
      prompt(2_000, 'h1', 'Step 1 is done, go on to step 2'),
      turn({ at: 3_000, uuid: 'a2', requestId: 'r2' }),
      prompt(4_000, 'p2', 'thanks'),
      turn({ at: 5_000, uuid: 'a3', requestId: 'r3' }),
    ]);
    const { messages } = buildTimeline(stats, MODEL, new Map(), new Set(['h1']));
    expect(messages.map((m) => [m.uuid, m.turns.length])).toEqual([['p1', 2], ['p2', 1]]);
    const cost = (list: typeof messages) => list.reduce((sum, m) => sum + m.cost, 0);
    expect(cost(messages)).toBeCloseTo(cost(buildTimeline(stats, MODEL).messages));
  });

  it('has no leading group when the session opens with a prompt', () => {
    const { messages } = timeline([prompt(0, 'p1'), turn({ at: 500, uuid: 'a1', requestId: 'r1' })]);
    expect(messages.map((m) => m.kind)).toEqual(['prompt']);
  });

  it('groups the live branch only, and bills the rewound turns outside messages', () => {
    const entries: TranscriptEntry[] = [
      prompt(0, 'p1', 'first', null),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', parentUuid: 'p1', usage: { input: 10, output: 1 } }),
      prompt(2_000, 'p-dead', 'abandoned', 'a1'),
      turn({ at: 3_000, uuid: 'a-dead', requestId: 'r-dead', parentUuid: 'p-dead', usage: { input: 5_000, output: 200 } }),
      prompt(6_000, 'p2', 'second', 'a1'),
      turn({ at: 7_000, uuid: 'a2', requestId: 'r2', parentUuid: 'p2', usage: { input: 1_000, output: 5 } }),
    ];
    const { stats, messages, offMessageCost } = timeline(entries);
    expect(messages.map((m) => m.text)).toEqual(['first', 'second']);
    expect(messages.flatMap((m) => m.turns.map((t) => t.uuid))).toEqual(['a1', 'a2']);
    expect(offMessageCost).toBeGreaterThan(0);
    const sum = messages.reduce((s, m) => s + m.cost, 0) + offMessageCost;
    expect(sum).toBeCloseTo(passTotal(stats), 12);
  });

  it('counts a compaction in the message it happened in, and reads the context after it', () => {
    const { messages } = timeline([
      prompt(0, 'p1', 'long task', null),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', parentUuid: 'p1', usage: { input: 10, cacheRead: 150_000 } }),
      {
        type: 'system', subtype: 'compact_boundary', uuid: 'cb', parentUuid: null, logicalParentUuid: 'a1',
        timestamp: at(2_000),
      },
      {
        type: 'user', uuid: 'sum', parentUuid: 'cb', isCompactSummary: true, timestamp: at(2_001),
        message: { role: 'user', content: 'This session is being continued…' },
      },
      turn({ at: 3_000, uuid: 'a2', requestId: 'r2', parentUuid: 'sum', usage: { input: 10, cacheRead: 20_000 } }),
      prompt(4_000, 'p2', 'next', 'a2'),
      turn({ at: 5_000, uuid: 'a3', requestId: 'r3', parentUuid: 'p2' }),
    ]);
    expect(messages.map((m) => [m.text, m.turns.length, m.compactions])).toEqual([
      ['long task', 2, 1],
      ['next', 1, 0],
    ]);
    expect(messages[0].contextTokens).toBe(20_010);
  });

  it('reads a prompt with only an image as empty text, and folds an interrupt marker into the message before it', () => {
    const { messages } = timeline([
      prompt(0, 'p1', [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x' } }]),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1' }),
      prompt(2_000, 'int', [{ type: 'text', text: '[Request interrupted by user]' }]),
      turn({ at: 3_000, uuid: 'a2', requestId: 'r2' }),
    ]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ uuid: 'p1', text: '' });
    expect(messages[0].turns.map((t) => t.uuid)).toEqual(['a1', 'a2']);
  });

  it('sums parallel tool calls of one turn into the message by category', () => {
    const { messages } = timeline([
      prompt(0, 'p1'),
      turn({
        at: 1_000, uuid: 'a1', requestId: 'r1',
        content: [
          use('t1', 'Read', { file_path: '/repo/src/app.ts' }),
          use('t2', 'Bash', { command: 'pnpm build', description: 'Build the app' }),
          use('t3', 'mcp__docs__search', { q: 'x' }),
        ],
      }),
      result(1_400, 'r-t1', 't1'),
      result(1_700, 'r-t3', 't3'),
      result(3_000, 'r-t2', 't2'),
      turn({ at: 4_000, uuid: 'a2', requestId: 'r2' }),
    ]);
    const [m] = messages;
    expect(m.turns).toHaveLength(2);
    expect(m.turns[0].tools.map((t) => [t.name, t.label])).toEqual([
      ['Read', 'app.ts'], ['mcp__docs__search', undefined], ['Bash', 'Build the app'],
    ]);
    expect(m.localToolMs).toBe(400 + 2_000);
    expect(m.mcpMs).toBe(700);
    expect(m.apiMs).toBe(1_000 + 1_000);
  });
});

describe('buildTimeline — cost', () => {
  it('adds messages and the off-message amount up to the pass total, cache-write split included', () => {
    const entries: TranscriptEntry[] = [
      turn({ at: 0, uuid: 'a0', requestId: 'r0', usage: { input: 3_000, create1h: 40_000 } }),
      prompt(1_000, 'p1'),
      turn({ at: 2_000, uuid: 'a1', requestId: 'r1', usage: { input: 50, cacheRead: 40_000, create5m: 9_000, output: 800 } }),
      prompt(3_000, 'p2'),
      turn({ at: 4_000, uuid: 'a2', requestId: 'r2', usage: { input: 70, cacheRead: 49_000, create1h: 2_000, output: 1_200 } }),
      // A sidechain run with no meta to match it.
      turn({ at: 4_500, uuid: 's1', requestId: 'sr1', sidechain: true, agentId: 'lost', model: 'claude-haiku-4-5', usage: { input: 9_999 } }),
    ];
    const { stats, messages, offMessageCost } = timeline(entries);
    for (const m of messages) expect(m.cost).toBeCloseTo(m.turns.reduce((s, t) => s + t.cost, 0), 12);
    const sum = messages.reduce((s, m) => s + m.cost, 0) + offMessageCost;
    expect(sum).toBeCloseTo(passTotal(stats), 12);
    expect(offMessageCost).toBeCloseTo(costOfSubagentUsage(stats.rollup.subagentUsage), 12);
  });

  it('charges a subagent to the turn that dispatched it, a nested one rolled up by parentAgentId', () => {
    const entries: TranscriptEntry[] = [
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', usage: {}, content: [use('tu-agent', 'Agent', { description: 'Explore', subagent_type: 'Explore' })] }),
      result(2_000, 'res', 'tu-agent'),
      turn({ at: 2_500, uuid: 's1', requestId: 'sr1', sidechain: true, agentId: 'top', model: 'claude-haiku-4-5', usage: { input: 1_000_000 } }),
      turn({ at: 2_600, uuid: 's2', requestId: 'sr2', sidechain: true, agentId: 'deep', model: 'claude-haiku-4-5', usage: { input: 1_000_000 } }),
      prompt(3_000, 'p2'),
      turn({ at: 4_000, uuid: 'a2', requestId: 'r2', usage: {} }),
    ];
    const metas = new Map<string, SubagentMeta>([
      ['top', { toolUseId: 'tu-agent', parentAgentId: '', description: 'Explore', agentType: 'Explore' }],
      ['deep', { toolUseId: 'tu-unseen', parentAgentId: 'top', description: '', agentType: 'general-purpose' }],
    ]);
    const { stats, messages, subagents, offMessageCost } = timeline(entries, metas);
    const both = costOfSubagentUsage(stats.rollup.subagentUsage);
    expect(messages[0].cost).toBeCloseTo(both, 12);
    expect(messages[0].turns[0].cost).toBeCloseTo(both, 12);
    expect(messages[1].cost).toBe(0);
    expect(offMessageCost).toBe(0);
    expect(subagents).toEqual([
      { useId: 'tu-agent', description: 'Explore', agentType: 'Explore', ms: 1_000, cost: expect.any(Number) },
    ]);
    expect(subagents[0].cost).toBeCloseTo(both, 12);
  });

  it('bills a run outside messages when its parent chain breaks', () => {
    const entries: TranscriptEntry[] = [
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', usage: {}, content: [use('tu-agent', 'Agent', {})] }),
      turn({ at: 1_500, uuid: 's1', requestId: 'sr1', sidechain: true, agentId: 'orphan', usage: { input: 1_000 } }),
    ];
    const metas = new Map<string, SubagentMeta>([
      ['orphan', { toolUseId: 'tu-x', parentAgentId: 'missing', description: '', agentType: '' }],
    ]);
    const { messages, offMessageCost, subagents } = timeline(entries, metas);
    expect(messages[0].cost).toBe(0);
    expect(offMessageCost).toBeGreaterThan(0);
    // Still dispatched and running: listed, with nothing matched to it yet.
    expect(subagents).toMatchObject([{ useId: 'tu-agent', ms: 0, cost: 0 }]);
  });
});

describe('buildTimeline — what opens a message', () => {
  it('opens a message for one sent mid-turn, which the CLI writes as an attachment', () => {
    const queued = {
      type: 'attachment', uuid: 'q1', parentUuid: 'a1', timestamp: at(1_500),
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'and add a test' },
    } as unknown as TranscriptEntry;
    const { messages } = timeline([
      prompt(0, 'p1', 'first', null),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', parentUuid: 'p1' }),
      queued,
      turn({ at: 2_000, uuid: 'a2', requestId: 'r2', parentUuid: 'q1' }),
    ]);
    expect(messages.map((m) => [m.text, m.uuid, m.turns.length])).toEqual([
      ['first', 'p1', 1],
      ['and add a test', 'q1', 1],
    ]);
  });

  it('opens a message, with no text, for a prompt that is only what the composer attached', () => {
    const { messages } = timeline([
      prompt(0, 'p1', 'first'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1' }),
      prompt(2_000, 'p2', 'Attached files:\n- /Users/x/a.png'),
      turn({ at: 3_000, uuid: 'a2', requestId: 'r2' }),
    ]);
    expect(messages.map((m) => [m.text, m.turns.length])).toEqual([['first', 1], ['', 1]]);
  });
});

describe('buildTimeline — a subagent run', () => {
  const meta = new Map<string, SubagentMeta>([
    ['bg', { toolUseId: 'tu-agent', parentAgentId: '', description: 'Review', agentType: 'reviewer' }],
  ]);
  const side = (ms: number, uuid: string): TranscriptEntry =>
    turn({ at: ms, uuid, requestId: `s-${uuid}`, sidechain: true, agentId: 'bg', usage: { input: 10 } });
  const sidePrompt = (ms: number, uuid: string): TranscriptEntry =>
    ({ ...prompt(ms, uuid, 'go on'), isSidechain: true, agentId: 'bg' });

  it('times a background agent by its own sidechain, not by the call answered at launch', () => {
    const { subagents } = timeline([
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', content: [use('tu-agent', 'Agent', {})] }),
      result(1_050, 'res', 'tu-agent'),
      sidePrompt(1_100, 's0'),
      side(31_100, 's1'),
      side(61_100, 's2'),
    ], meta);
    expect(subagents[0].ms).toBe(60_000);
  });

  it('leaves out the idle time before an agent is resumed', () => {
    const { subagents } = timeline([
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', content: [use('tu-agent', 'Agent', {})] }),
      result(1_050, 'res', 'tu-agent'),
      sidePrompt(1_100, 's0'),
      side(61_100, 's1'),
      sidePrompt(3_661_100, 's2'),
      side(3_691_100, 's3'),
    ], meta);
    expect(subagents[0].ms).toBe(90_000);
  });

  it("keeps a foreground agent's permission wait out of its time", () => {
    const entries: TranscriptEntry[] = [
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1', content: [use('tu-agent', 'Agent', {})] }),
      sidePrompt(1_100, 's0'),
      side(700_000, 's1'),
      result(721_000, 'res', 'tu-agent'),
    ];
    const stats = computeStats(entries, [{
      toolUseId: 'tu-inner', agentToolUseId: 'tu-agent', toolName: 'Bash',
      shownAt: T0 + 10_000, answeredAt: T0 + 610_000, outcome: 'allowed',
    }]);
    const { subagents } = buildTimeline(stats, MODEL, meta);
    expect(subagents[0].ms).toBe(120_000);
  });

  it('says how much of the off-message amount is subagents without a call', () => {
    const { offMessageCost, unmatchedSubagentCost } = timeline([
      prompt(0, 'p1'),
      turn({ at: 1_000, uuid: 'a1', requestId: 'r1' }),
      turn({ at: 1_500, uuid: 's1', requestId: 'sr1', sidechain: true, agentId: 'orphan', usage: { input: 1_000 } }),
    ]);
    expect(unmatchedSubagentCost).toBeGreaterThan(0);
    expect(unmatchedSubagentCost).toBe(offMessageCost);
  });
});

describe('promptExcerpt', () => {
  const entry = (content: unknown): TranscriptEntry =>
    ({ type: 'user', uuid: 'u', message: { role: 'user', content } }) as TranscriptEntry;

  it('takes the first non-empty line, cut to MESSAGE_EXCERPT_MAX_CHARS', () => {
    expect(promptExcerpt(entry('\n\n  fix the build\nthen ship'))).toBe('fix the build');
    const long = promptExcerpt(entry('x'.repeat(MESSAGE_EXCERPT_MAX_CHARS * 2)))!;
    expect(long).toHaveLength(MESSAGE_EXCERPT_MAX_CHARS);
    expect(long.endsWith('…')).toBe(true);
  });

  it('reads a slash command as its name and arguments', () => {
    const text = '<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>253</command-args>';
    expect(promptExcerpt(entry(text))).toBe('/review 253');
  });

  it('opens no message for what nobody typed', () => {
    expect(promptExcerpt(entry('<task-notification><task-id>x</task-id></task-notification>'))).toBeNull();
    expect(promptExcerpt(entry('<local-command-stdout>Set model</local-command-stdout>'))).toBeNull();
    expect(promptExcerpt(entry('[Request interrupted by user for tool use]'))).toBeNull();
  });
});

describe('toolLabel', () => {
  it('names a Bash call by its description, else the start of its command', () => {
    expect(toolLabel('Bash', { command: 'pnpm build', description: 'Build it' })).toBe('Build it');
    expect(toolLabel('Bash', { command: '\ncd web &&\nnpm test' })).toBe('cd web &&');
  });

  it("names a file tool by the file's base name", () => {
    expect(toolLabel('Edit', { file_path: '/Users/x/repo/server/src/stats/compute.ts' })).toBe('compute.ts');
    expect(toolLabel('Read', { file_path: 'C:\\repo\\README.md' })).toBe('README.md');
    expect(toolLabel('NotebookEdit', { notebook_path: '/n/a.ipynb' })).toBe('a.ipynb');
  });

  it('names a subagent by its description', () => {
    expect(toolLabel('Agent', { description: 'Explore the repo', subagent_type: 'Explore' })).toBe('Explore the repo');
  });

  it('cuts to TOOL_LABEL_MAX_CHARS', () => {
    const label = toolLabel('Bash', { description: 'y'.repeat(TOOL_LABEL_MAX_CHARS + 10) });
    expect(label).toHaveLength(TOOL_LABEL_MAX_CHARS);
  });

  it('has no label for other tools or an input of the wrong shape', () => {
    expect(toolLabel('Grep', { pattern: 'x' })).toBe('');
    expect(toolLabel('Bash', null)).toBe('');
    expect(toolLabel('Bash', { command: 42 })).toBe('');
    expect(toolLabel('Read', 'file.ts')).toBe('');
  });
});
