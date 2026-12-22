import { describe, it, expect } from 'vitest';
import {
  mergeHistograms,
  histogramP50,
  toolLeaderboard,
  daySeries,
  cacheRatioSeries,
  windowTotals,
  deltaVsPrevious,
  type WindowRow,
} from '../src/stats/window.js';
import {
  HIST_BUCKET_BOUNDS_MS,
  HIST_BUCKET_COUNT,
  TOOL_LEADERBOARD_LIMIT,
} from '../src/stats/constants.js';
import type { StatsRollup, ToolStat, SubagentModelUsage } from '../src/stats/compute.js';


function emptyBuckets(): number[] {
  return new Array(HIST_BUCKET_COUNT).fill(0);
}

function rollup(overrides: Partial<StatsRollup> = {}): StatsRollup {
  return {
    apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, turns: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    cacheCreation5mTokens: 0, cacheCreation1hTokens: 0, thinkingTokens: 0, subagentTokens: 0,
    subagentUsage: {},
    toolCalls: 0, toolErrors: 0, toolBreakdown: {},
    humanWaitMs: 0, humanBreakdown: {}, permissionBreakdown: {},
    ...overrides,
  };
}

function subagentUsage(overrides: Partial<SubagentModelUsage> = {}): SubagentModelUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0, ...overrides };
}

function row(overrides: Omit<Partial<WindowRow>, 'rollup'> & { rollup?: Partial<StatsRollup> } = {}): WindowRow {
  const { rollup: rollupOverrides, ...rest } = overrides;
  return {
    sessionId: 's1',
    lastAt: Date.parse('2026-09-20T12:00:00.000Z'),
    projectDir: '/proj',
    model: 'claude-sonnet-5',
    rollup: rollup(rollupOverrides),
    ...rest,
  };
}

describe('mergeHistograms', () => {
  it('sums bucket counts element-wise', () => {
    const a = [1, 0, 2, 0, 0, 0, 0, 0, 0, 0];
    const b = [0, 3, 1, 0, 0, 0, 0, 0, 0, 0];
    expect(mergeHistograms(a, b)).toEqual([1, 3, 3, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('treats missing entries on either side as zero', () => {
    expect(mergeHistograms([1, 2], [1, 2, 3])).toEqual([2, 4, 3]);
  });
});

describe('histogramP50 — geometric midpoint of the median bucket', () => {
  it('returns null for an empty histogram', () => {
    expect(histogramP50(emptyBuckets())).toBeNull();
  });

  it('picks the bucket holding the median sample and returns its geometric midpoint', () => {
    // Bounds: 250, 500, 1000, 2000, ... — bucket index 2 covers [500, 1000).
    const buckets = emptyBuckets();
    buckets[2] = 5; // all mass in one bucket: the median is unambiguous
    expect(histogramP50(buckets)).toBeCloseTo(Math.sqrt(500 * 1000), 6);
  });

  it('hand-computed: cumulative count crossing the halfway mark selects the bucket', () => {
    const buckets = emptyBuckets();
    // bucket 0: [.., 250) x2, bucket 1: [250,500) x1, bucket 3: [1000,2000) x2
    buckets[0] = 2;
    buckets[1] = 1;
    buckets[3] = 2;
    // total 5, target 2.5 -> cumulative after bucket0=2 (<2.5), after bucket1=3 (>=2.5)
    // median bucket is index 1: [bounds[0], bounds[1]) = [250, 500)
    expect(histogramP50(buckets)).toBeCloseTo(Math.sqrt(250 * 500), 6);
  });

  it('extends the log2 spacing for the open bottom bucket', () => {
    const buckets = emptyBuckets();
    buckets[0] = 1;
    const first = HIST_BUCKET_BOUNDS_MS[0];
    expect(histogramP50(buckets)).toBeCloseTo(Math.sqrt((first / 2) * first), 6);
  });

  it('extends the log2 spacing for the open top bucket', () => {
    const buckets = emptyBuckets();
    buckets[buckets.length - 1] = 1;
    const last = HIST_BUCKET_BOUNDS_MS[HIST_BUCKET_BOUNDS_MS.length - 1];
    expect(histogramP50(buckets)).toBeCloseTo(Math.sqrt(last * (last * 2)), 6);
  });
});

function toolStat(overrides: Partial<ToolStat> = {}): ToolStat {
  return { calls: 0, errors: 0, ms: 0, resultChars: 0, buckets: emptyBuckets(), ...overrides };
}

describe('toolLeaderboard', () => {
  it('aggregates calls, errors, ms, resultChars and p50 per tool across rows, and flags MCP tools', () => {
    const rows: WindowRow[] = [
      row({
        sessionId: 's1',
        rollup: {
          toolBreakdown: {
            Read: toolStat({ calls: 2, errors: 0, ms: 100, resultChars: 40 }),
            'mcp__atlas__docs_read': toolStat({ calls: 3, errors: 1, ms: 9000, resultChars: 5000 }),
          },
        },
      }),
      row({
        sessionId: 's2',
        rollup: {
          toolBreakdown: {
            Read: toolStat({ calls: 1, errors: 0, ms: 50, resultChars: 10 }),
          },
        },
      }),
    ];
    const { slowest, mostExpensive } = toolLeaderboard(rows);
    const read = slowest.find((e) => e.tool === 'Read');
    expect(read).toMatchObject({ calls: 3, errors: 0, ms: 150, resultChars: 50, isMcp: false });
    const mcp = slowest.find((e) => e.tool === 'mcp__atlas__docs_read');
    expect(mcp).toMatchObject({ calls: 3, errors: 1, ms: 9000, resultChars: 5000, isMcp: true });
    expect(mostExpensive[0].tool).toBe('mcp__atlas__docs_read'); // largest resultChars first
  });

  it('sorts slowest by total ms descending and most-expensive by resultChars descending, independently', () => {
    const rows: WindowRow[] = [
      row({
        rollup: {
          toolBreakdown: {
            A: toolStat({ calls: 1, ms: 100, resultChars: 5000 }),
            B: toolStat({ calls: 1, ms: 9000, resultChars: 10 }),
          },
        },
      }),
    ];
    const { slowest, mostExpensive } = toolLeaderboard(rows);
    expect(slowest.map((e) => e.tool)).toEqual(['B', 'A']);
    expect(mostExpensive.map((e) => e.tool)).toEqual(['A', 'B']);
  });

  it('caps both rankings at the leaderboard limit', () => {
    const toolBreakdown: Record<string, ToolStat> = {};
    for (let i = 0; i < TOOL_LEADERBOARD_LIMIT + 5; i++) {
      toolBreakdown[`Tool${i}`] = toolStat({ calls: 1, ms: i + 1, resultChars: i + 1 });
    }
    const rows: WindowRow[] = [row({ rollup: { toolBreakdown } })];
    const { slowest, mostExpensive } = toolLeaderboard(rows);
    expect(slowest).toHaveLength(TOOL_LEADERBOARD_LIMIT);
    expect(mostExpensive).toHaveLength(TOOL_LEADERBOARD_LIMIT);
  });
});

describe('daySeries', () => {
  it('buckets sessions by the local calendar day of lastAt and sums the four categories', () => {
    const day1 = new Date(2026, 8, 20, 10, 0, 0).getTime(); // local time, Sep 20
    const day2 = new Date(2026, 8, 21, 9, 0, 0).getTime(); // Sep 21
    const rows: WindowRow[] = [
      row({ lastAt: day1, rollup: { apiMs: 100, localToolMs: 50, mcpMs: 10, subagentMs: 5 } }),
      row({ lastAt: day1 + 1000, rollup: { apiMs: 200, localToolMs: 0, mcpMs: 0, subagentMs: 0 } }),
      row({ lastAt: day2, rollup: { apiMs: 10, localToolMs: 10, mcpMs: 10, subagentMs: 10 } }),
    ];
    const series = daySeries(rows);
    expect(series).toHaveLength(2);
    const [d1, d2] = series;
    expect(d1.apiMs).toBe(300);
    expect(d1.localToolMs).toBe(50);
    expect(d1.busyMs).toBe(300 + 50 + 10 + 5);
    expect(d2.busyMs).toBe(40);
    // sorted ascending
    expect(d1.day < d2.day).toBe(true);
  });

  it('does not split a midnight-spanning session — it lands entirely on its lastAt day', () => {
    // A session that started the day before lastAt still counts wholly on lastAt's day.
    const late = new Date(2026, 8, 21, 0, 30, 0).getTime(); // just after local midnight
    const rows: WindowRow[] = [row({ lastAt: late, rollup: { apiMs: 999 } })];
    const series = daySeries(rows);
    expect(series).toHaveLength(1);
    const expectedDay = `${2026}-09-21`;
    expect(series[0].day).toBe(expectedDay);
    expect(series[0].apiMs).toBe(999);
  });
});

describe('cacheRatioSeries', () => {
  it('computes cacheRead / (input + cacheRead + cacheCreation) per day', () => {
    const day = new Date(2026, 8, 20, 10, 0, 0).getTime();
    const rows: WindowRow[] = [
      row({ lastAt: day, rollup: { inputTokens: 100, cacheReadTokens: 300, cacheCreationTokens: 100 } }),
    ];
    const series = cacheRatioSeries(rows);
    expect(series).toHaveLength(1);
    expect(series[0].ratio).toBeCloseTo(300 / 500, 6);
  });

  it('reports null ratio for a day with no priced tokens at all', () => {
    const day = new Date(2026, 8, 20, 10, 0, 0).getTime();
    const rows: WindowRow[] = [row({ lastAt: day, rollup: {} })];
    expect(cacheRatioSeries(rows)[0].ratio).toBeNull();
  });
});

describe('windowTotals', () => {
  it('sums tokens, busy split, wall clock and cost, and computes cost per session', () => {
    const rows: WindowRow[] = [
      row({
        model: 'claude-sonnet-5',
        wallClockMs: 10_000,
        rollup: { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, apiMs: 100 },
      }),
      row({
        model: 'claude-opus-5',
        wallClockMs: 5_000,
        rollup: { inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000, apiMs: 50 },
      }),
    ];
    const totals = windowTotals(rows);
    expect(totals.inputTokens).toBe(2_000_000);
    expect(totals.outputTokens).toBe(1_000_000);
    expect(totals.cacheReadTokens).toBe(1_000_000);
    expect(totals.wallClockMs).toBe(15_000);
    expect(totals.apiMs).toBe(150);
    expect(totals.sessionCount).toBe(2);
    // sonnet: 1*$2 + 1*$10 = 12; opus: 1*$5 + 1*$0.5(cache read) = 5.5
    expect(totals.costTotal).toBeCloseTo(12 + 5.5, 6);
    expect(totals.costPerSession).toBeCloseTo(totals.costTotal / 2, 6);
    expect(totals.cachedRatio).toBeCloseTo(1_000_000 / (2_000_000 + 1_000_000), 6);
  });

  it('treats a missing wallClockMs as zero and returns nulls for an empty window', () => {
    const totals = windowTotals([]);
    expect(totals.sessionCount).toBe(0);
    expect(totals.costTotal).toBe(0);
    expect(totals.costPerSession).toBeNull();
    expect(totals.cachedRatio).toBeNull();
    expect(totals.wallClockMs).toBe(0);
  });

  // Finding 3 / controller Ruling 11 — subagent spend must enter the window
  // cost total, priced per the subagent's own (often cheaper) model.
  it('folds subagent spend into costTotal, priced at the subagent\'s own model rate', () => {
    const rows: WindowRow[] = [
      row({
        model: 'claude-sonnet-5',
        rollup: {
          inputTokens: 1_000_000,
          subagentUsage: { 'claude-haiku-4-5': subagentUsage({ input: 1_000_000 }) },
        },
      }),
    ];
    const totals = windowTotals(rows);
    // sonnet main thread: 1*$2 = 2; haiku subagent: 1*$1 = 1
    expect(totals.costTotal).toBeCloseTo(2 + 1, 6);
  });
});

describe('deltaVsPrevious', () => {
  it('computes a positive percentage change', () => {
    expect(deltaVsPrevious(118, 100)).toBeCloseTo(18, 6);
  });

  it('computes a negative percentage change', () => {
    expect(deltaVsPrevious(80, 100)).toBeCloseTo(-20, 6);
  });

  it('returns 0 when both current and previous are zero', () => {
    expect(deltaVsPrevious(0, 0)).toBe(0);
  });

  it('returns null when previous is zero but current is not — no baseline to compare against', () => {
    expect(deltaVsPrevious(50, 0)).toBeNull();
  });
});

describe('human wait across the window', () => {
  const stat = (calls: number, ms: number): ToolStat => {
    const buckets = emptyBuckets();
    buckets[HIST_BUCKET_COUNT - 1] = calls;
    return { calls, errors: 0, ms, resultChars: 0, buckets };
  };
  // A terminal session's permission breakdown is empty in practice; one is
  // given here so the test shows it is ignored rather than merely absent.
  const rows: WindowRow[] = [
    row({
      sessionId: 'orbital',
      permissionTimed: true,
      rollup: {
        humanWaitMs: 1_000,
        humanBreakdown: { AskUserQuestion: stat(2, 600) },
        permissionBreakdown: { Bash: stat(3, 400) },
      },
    }),
    row({
      sessionId: 'terminal',
      rollup: {
        humanWaitMs: 500,
        humanBreakdown: { AskUserQuestion: stat(1, 500) },
        permissionBreakdown: { Edit: stat(9, 9) },
      },
    }),
  ];

  it('counts permissions only in timed sessions and leaves out rows with no calls', () => {
    const { human, slowest } = toolLeaderboard(rows);
    expect(slowest).toEqual([]);
    expect(human.map((r) => r.tool)).toEqual(['AskUserQuestion', 'permission']);
    expect(human[0]).toMatchObject({ calls: 3, ms: 1_100, byTool: {} });
    expect(human[1]).toMatchObject({ calls: 3, ms: 400, byTool: { Bash: 3 } });
    expect(windowTotals(rows)).toMatchObject({
      humanWaitMs: 1_500, questionCount: 3, planCount: 0, permissionCount: 3, timedSessionCount: 1,
    });
  });

  it('has no permission row when no session in range was timed', () => {
    const terminalOnly = rows.slice(1);
    expect(toolLeaderboard(terminalOnly).human.map((r) => r.tool)).toEqual(['AskUserQuestion']);
    expect(windowTotals(terminalOnly)).toMatchObject({ permissionCount: 0, timedSessionCount: 0 });
  });
});
