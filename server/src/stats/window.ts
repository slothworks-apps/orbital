import { DEFAULT_PROVIDER } from '@orbital/shared/providers';
import type { ProviderStats } from '@orbital/shared/stats';
import { toolActionOf, type ToolActionKind } from '@orbital/shared/toolActions';
import { toolKind, type StatsRollup } from './compute.js';
import { sessionCost } from './pricing.js';
import type { TakenCost } from './taken.js';
import {
  HIST_BUCKET_BOUNDS_MS,
  HIST_BUCKET_COUNT,
  TOOL_LEADERBOARD_LIMIT,
} from './constants.js';

/**
 * One per-session input row the window-level derivations fold over. Task 4
 * assembles these from `session_stats ⋈ sessions`; `wallClockMs` is its own
 * job to compute (`sessions.lastAt − firstAt`) since that pair does not live
 * in `StatsRollup`.
 */
export interface WindowRow {
  sessionId: string;
  /** Epoch ms — the bucketing key for daySeries/cacheRatioSeries. */
  lastAt: number;
  projectDir: string;
  model: string;
  /** Whose prices apply (`sessionCost`). Absent reads as Claude's. */
  provider?: string;
  /** What the provider's driver counted, where the prices here are not its. */
  takenCost?: TakenCost | null;
  rollup: StatsRollup;
  wallClockMs?: number;
  /**
   * Whether the runner timed this session's permission prompts — every session
   * Orbital runs, never a terminal one (spec 2026-09-30-human-wait-tools-design).
   * Absent reads as false.
   */
  permissionTimed?: boolean;
}

/** `AskUserQuestion` and `ExitPlanMode` — the tools of a `HumanWaitRow`, by the names a rollup keeps them under. */
const QUESTION_TOOL = 'AskUserQuestion';
const PLAN_TOOL = 'ExitPlanMode';

/** Elementwise sum; a histogram missing an index (mismatched lengths) contributes zero there. */
export function mergeHistograms(a: number[], b: number[]): number[] {
  const length = Math.max(a.length, b.length);
  const out = new Array<number>(length).fill(0);
  for (let i = 0; i < length; i++) out[i] = (a[i] ?? 0) + (b[i] ?? 0);
  return out;
}

/**
 * The [lower, upper) bound pair a bucket index represents. The two open-ended
 * buckets (below the first bound, above the last) have no real lower/upper
 * bound to average — extending the same log2 spacing the bounds already use
 * keeps their geometric midpoint meaningful instead of collapsing to zero or
 * infinity.
 */
function bucketRange(index: number): [number, number] {
  const bounds = HIST_BUCKET_BOUNDS_MS;
  if (index <= 0) return [bounds[0] / 2, bounds[0]];
  if (index >= bounds.length) return [bounds[bounds.length - 1], bounds[bounds.length - 1] * 2];
  return [bounds[index - 1], bounds[index]];
}

/**
 * p50 estimated as the geometric midpoint of the bucket holding the median
 * sample — exact enough for the leaderboard without keeping
 * every individual duration (spec §Data model, `toolBreakdown.buckets`).
 */
export function histogramP50(buckets: number[]): number | null {
  const total = buckets.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const target = total / 2;
  let cumulative = 0;
  for (let i = 0; i < buckets.length; i++) {
    cumulative += buckets[i];
    if (cumulative >= target) {
      const [lower, upper] = bucketRange(i);
      return Math.sqrt(lower * upper);
    }
  }
  const [lower, upper] = bucketRange(buckets.length - 1);
  return Math.sqrt(lower * upper);
}

export interface ToolLeaderboardEntry {
  tool: string;
  isMcp: boolean;
  calls: number;
  errors: number;
  ms: number;
  p50Ms: number | null;
  resultChars: number;
}

/**
 * One row of the leaderboard's unranked `YOU` group: a question, a plan
 * approval, or every permission prompt together. `ms` and `p50Ms` are the
 * user's wait. `byTool` is the permission row's calls per prompted tool, and
 * empty on the other two.
 */
export interface HumanWaitRow {
  tool: typeof QUESTION_TOOL | typeof PLAN_TOOL | 'permission';
  calls: number;
  ms: number;
  p50Ms: number | null;
  byTool: Record<string, number>;
}

export interface ToolLeaderboard {
  slowest: ToolLeaderboardEntry[];
  mostExpensive: ToolLeaderboardEntry[];
  /** In the order AskUserQuestion, ExitPlanMode, permission; a row with no calls is left out. */
  human: HumanWaitRow[];
}

type ToolAggregate = { calls: number; errors: number; ms: number; resultChars: number; buckets: number[] };

/** Per tool name, summed across the rows' `pick`ed breakdown. */
function aggregateBreakdown(
  rows: WindowRow[],
  pick: (row: WindowRow) => StatsRollup['toolBreakdown'],
): Map<string, ToolAggregate> {
  const agg = new Map<string, ToolAggregate>();
  for (const row of rows) {
    for (const [name, stat] of Object.entries(pick(row))) {
      const entry = agg.get(name) ?? {
        calls: 0,
        errors: 0,
        ms: 0,
        resultChars: 0,
        buckets: new Array<number>(HIST_BUCKET_COUNT).fill(0),
      };
      entry.calls += stat.calls;
      entry.errors += stat.errors;
      entry.ms += stat.ms;
      entry.resultChars += stat.resultChars;
      entry.buckets = mergeHistograms(entry.buckets, stat.buckets);
      agg.set(name, entry);
    }
  }
  return agg;
}

/**
 * Per tool across the window, both rankings capped at TOOL_LEADERBOARD_LIMIT
 * (spec §API, overview endpoint), and the human-wait rows beside them, which
 * are never ranked.
 */
export function toolLeaderboard(rows: WindowRow[]): ToolLeaderboard {
  const agg = aggregateBreakdown(rows, (row) => row.rollup.toolBreakdown);
  // A rollup stored before human-wait tools left `toolBreakdown` can still
  // hold them until the re-index reaches it.
  for (const name of agg.keys()) if (toolKind(name) === 'human') agg.delete(name);
  const entries: ToolLeaderboardEntry[] = Array.from(agg.entries()).map(([tool, v]) => ({
    tool,
    isMcp: toolKind(tool) === 'mcp',
    calls: v.calls,
    errors: v.errors,
    ms: v.ms,
    p50Ms: histogramP50(v.buckets),
    resultChars: v.resultChars,
  }));
  const slowest = [...entries].sort((a, b) => b.ms - a.ms).slice(0, TOOL_LEADERBOARD_LIMIT);
  const mostExpensive = [...entries].sort((a, b) => b.resultChars - a.resultChars).slice(0, TOOL_LEADERBOARD_LIMIT);
  return { slowest, mostExpensive, human: humanWaitRows(rows) };
}

function humanWaitRows(rows: WindowRow[]): HumanWaitRow[] {
  const human = aggregateBreakdown(rows, (row) => row.rollup.humanBreakdown);
  const out: HumanWaitRow[] = [];
  for (const tool of [QUESTION_TOOL, PLAN_TOOL] as const) {
    const v = human.get(tool);
    if (!v || v.calls === 0) continue;
    out.push({ tool, calls: v.calls, ms: v.ms, p50Ms: histogramP50(v.buckets), byTool: {} });
  }
  // Only timed sessions: a terminal session's prompts were never measured, so
  // folding its zero in would read as "no prompts" rather than "not known".
  const timed = rows.filter((row) => row.permissionTimed);
  const permission = aggregateBreakdown(timed, (row) => row.rollup.permissionBreakdown);
  let calls = 0;
  let ms = 0;
  let buckets = new Array<number>(HIST_BUCKET_COUNT).fill(0);
  const byTool: Record<string, number> = {};
  for (const [name, v] of permission) {
    calls += v.calls;
    ms += v.ms;
    buckets = mergeHistograms(buckets, v.buckets);
    byTool[name] = v.calls;
  }
  if (calls > 0) out.push({ tool: 'permission', calls, ms, p50Ms: histogramP50(buckets), byTool });
  return out;
}

/** `YYYY-MM-DD` in local time — the bucketing key daySeries/cacheRatioSeries share. */
function localDayKey(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface DayBusy {
  day: string;
  apiMs: number;
  localToolMs: number;
  mcpMs: number;
  subagentMs: number;
  busyMs: number;
  /** Beside `busyMs`, never inside it. */
  humanWaitMs: number;
}

/**
 * Per calendar day, keyed by each session's `lastAt` in local time. A
 * midnight-spanning session is not split across two days — it lands wholly
 * on its `lastAt` day (controller ruling, spec §Web UI dashboard).
 */
export function daySeries(rows: WindowRow[]): DayBusy[] {
  const byDay = new Map<string, DayBusy>();
  for (const row of rows) {
    const day = localDayKey(row.lastAt);
    const entry = byDay.get(day) ?? {
      day, apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, busyMs: 0, humanWaitMs: 0,
    };
    entry.apiMs += row.rollup.apiMs;
    entry.localToolMs += row.rollup.localToolMs;
    entry.mcpMs += row.rollup.mcpMs;
    entry.subagentMs += row.rollup.subagentMs;
    entry.busyMs = entry.apiMs + entry.localToolMs + entry.mcpMs + entry.subagentMs;
    entry.humanWaitMs += row.rollup.humanWaitMs;
    byDay.set(day, entry);
  }
  return Array.from(byDay.values()).sort((a, b) => a.day.localeCompare(b.day));
}

export interface CacheRatioDay {
  day: string;
  ratio: number | null;
}

/** Per day, cacheRead / (input + cacheRead + cacheCreation) — the trend line behind the ≥80% target guide. */
export function cacheRatioSeries(rows: WindowRow[]): CacheRatioDay[] {
  const byDay = new Map<string, { cacheRead: number; input: number; cacheCreation: number }>();
  for (const row of rows) {
    const day = localDayKey(row.lastAt);
    const entry = byDay.get(day) ?? { cacheRead: 0, input: 0, cacheCreation: 0 };
    entry.cacheRead += row.rollup.cacheReadTokens;
    entry.input += row.rollup.inputTokens;
    entry.cacheCreation += row.rollup.cacheCreationTokens;
    byDay.set(day, entry);
  }
  return Array.from(byDay.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, v]) => {
      const total = v.input + v.cacheRead + v.cacheCreation;
      return { day, ratio: total > 0 ? v.cacheRead / total : null };
    });
}

export interface WindowTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** cacheRead / (input + cacheRead + cacheCreation); null when the window priced no tokens at all. */
  cachedRatio: number | null;
  apiMs: number;
  localToolMs: number;
  mcpMs: number;
  subagentMs: number;
  busyMs: number;
  wallClockMs: number;
  costTotal: number;
  /** Over the sessions with a known price alone; null when there is none. */
  costPerSession: number | null;
  /** Something in the window has no known cost: `costTotal` is what the rest costs. */
  costPartial: boolean;
  /** How much of `costTotal` is an estimate. */
  costEstimated: number;
  /** Sessions whose cost is not known, or only in part. */
  unpricedSessions: number;
  sessionCount: number;
  /** Every human wait in the window; beside `busyMs`, never inside it. */
  humanWaitMs: number;
  /** `AskUserQuestion` calls. */
  questionCount: number;
  /** `ExitPlanMode` calls. */
  planCount: number;
  /** Permission prompts, counted in timed sessions only. */
  permissionCount: number;
  /** Sessions whose permission prompts were timed — zero means `permissionCount` is not known. */
  timedSessionCount: number;
}

function breakdownCalls(breakdown: StatsRollup['toolBreakdown'], kind?: ToolActionKind): number {
  let calls = 0;
  for (const [name, stat] of Object.entries(breakdown)) {
    if (kind === undefined || toolActionOf(name).kind === kind) calls += stat.calls;
  }
  return calls;
}

/** The overview's stat tiles: tokens, busy split, wall clock and cost, each session priced by its own model. */
export function windowTotals(rows: WindowRow[]): WindowTotals {
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let apiMs = 0;
  let localToolMs = 0;
  let mcpMs = 0;
  let subagentMs = 0;
  let wallClockMs = 0;
  let costTotal = 0;
  let costEstimated = 0;
  let pricedSessions = 0;
  let unpricedSessions = 0;
  let humanWaitMs = 0;
  let questionCount = 0;
  let planCount = 0;
  let permissionCount = 0;
  let timedSessionCount = 0;

  for (const row of rows) {
    humanWaitMs += row.rollup.humanWaitMs;
    questionCount += breakdownCalls(row.rollup.humanBreakdown, 'question');
    planCount += breakdownCalls(row.rollup.humanBreakdown, 'plan');
    if (row.permissionTimed) {
      timedSessionCount++;
      permissionCount += breakdownCalls(row.rollup.permissionBreakdown);
    }
    inputTokens += row.rollup.inputTokens;
    outputTokens += row.rollup.outputTokens;
    cacheReadTokens += row.rollup.cacheReadTokens;
    cacheCreationTokens += row.rollup.cacheCreationTokens;
    apiMs += row.rollup.apiMs;
    localToolMs += row.rollup.localToolMs;
    mcpMs += row.rollup.mcpMs;
    subagentMs += row.rollup.subagentMs;
    wallClockMs += row.wallClockMs ?? 0;
    // Main thread priced by the session's own model, subagents priced per
    // their own model ids — subagents often run cheaper models (Ruling 11).
    const cost = sessionCost(row.rollup, row.model, row.provider ?? DEFAULT_PROVIDER, row.takenCost);
    costTotal += cost.main.total + cost.subagents;
    costEstimated += cost.estimated;
    if (cost.known) pricedSessions++;
    if (!cost.known || cost.partial) unpricedSessions++;
  }

  const pricedTotal = inputTokens + cacheReadTokens + cacheCreationTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    cachedRatio: pricedTotal > 0 ? cacheReadTokens / pricedTotal : null,
    apiMs,
    localToolMs,
    mcpMs,
    subagentMs,
    busyMs: apiMs + localToolMs + mcpMs + subagentMs,
    wallClockMs,
    costTotal,
    costPerSession: pricedSessions > 0 ? costTotal / pricedSessions : null,
    costPartial: unpricedSessions > 0,
    costEstimated,
    unpricedSessions,
    sessionCount: rows.length,
    humanWaitMs,
    questionCount,
    planCount,
    permissionCount,
    timedSessionCount,
  };
}

/** The window by provider, the one with the most sessions first. */
export function providerStats(rows: WindowRow[], nameOf: (provider: string) => string): ProviderStats[] {
  const byProvider = new Map<string, WindowRow[]>();
  for (const row of rows) {
    const provider = row.provider ?? DEFAULT_PROVIDER;
    const its = byProvider.get(provider);
    if (its) its.push(row);
    else byProvider.set(provider, [row]);
  }
  return [...byProvider].map(([provider, its]) => {
    const totals = windowTotals(its);
    return {
      provider, name: nameOf(provider), sessionCount: totals.sessionCount,
      tokens: totals.inputTokens + totals.cacheReadTokens + totals.cacheCreationTokens + totals.outputTokens,
      cost: totals.costPerSession === null ? null : totals.costTotal,
      costEstimated: totals.costEstimated, unpricedSessions: totals.unpricedSessions,
    };
  }).sort((a, b) => b.sessionCount - a.sessionCount || a.name.localeCompare(b.name));
}

/**
 * Percentage change of `current` over `previous`, for the "+18% vs prev 7d"
 * tile line. Null when `previous` is zero and `current` is not — there is no
 * baseline to express a percentage against.
 */
export function deltaVsPrevious(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null;
  return ((current - previous) / previous) * 100;
}
