import type { FastifyInstance } from 'fastify';
import { and, eq, gte, lt, lte, notInArray, type SQL } from 'drizzle-orm';
import { harnessMessages, sessions, sessionStats } from '../db/schema.js';
import { computeStats, type StatsRollup } from '../stats/compute.js';
import { sessionCost } from '../stats/pricing.js';
import type { TakenCost } from '../stats/taken.js';
import { buildTimeline, type SessionTimeline } from '../stats/messages.js';
import { timelineOfRows } from '../stats/takenTimeline.js';
import {
  cacheRatioSeries,
  daySeries,
  deltaVsPrevious,
  providerStats,
  toolLeaderboard,
  windowTotals,
  type WindowRow,
  type WindowTotals,
} from '../stats/window.js';
import { readSessionEntries, readSubagentMetas } from '../stats/transcript.js';
import { readPermissionWaits } from '../stats/store.js';
import type { RouteContext } from './routes.js';

type WindowParam = '24h' | '7d' | '30d' | 'all';

/** Wall-clock span each non-`all` window covers, ending now. */
const WINDOW_MS: Record<Exclude<WindowParam, 'all'>, number> = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
};

function isWindowParam(v: string): v is WindowParam {
  return v === '24h' || v === '7d' || v === '30d' || v === 'all';
}

/** One `session_stats ⋈ sessions` row, flattened rather than drizzle's default
 * nested-by-table shape (the indexer's join does the same for the same reason). */
interface JoinedRow {
  sessionId: string;
  title: string;
  projectDir: string;
  /** `sessions.resolvedModel` — the id the pricing table's prefixes match, not the requested `model` value. */
  model: string | null;
  provider: string;
  lastAt: number;
  firstAt: number | null;
  rollup: StatsRollup;
  takenCost: TakenCost | null;
  permissionTimed: boolean;
}

/**
 * The rollup as the drilldown serves it. `permissionTimed` is read off
 * `sessions.source` at every read rather than stored with the rollup: a
 * revive turns a terminal session into an Orbital one, and a stored copy
 * would lag until the next re-index.
 */
type ServedRollup = StatsRollup & { permissionTimed: boolean };

/** Every session Orbital runs has its permission prompts timed by the runner. */
function isPermissionTimed(source: string): boolean {
  return source !== 'terminal';
}

function emptyStatsRollup(): StatsRollup {
  return {
    apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, turns: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    cacheCreation5mTokens: 0, cacheCreation1hTokens: 0, thinkingTokens: 0, subagentTokens: 0,
    subagentUsage: {}, toolCalls: 0, toolErrors: 0, toolBreakdown: {},
    humanWaitMs: 0, humanBreakdown: {}, permissionBreakdown: {},
  };
}

/**
 * The overview's row source: an inner join, so a session not yet indexed for
 * stats (no `session_stats` row) is excluded rather than shown with a zeroed
 * rollup — it will appear once the indexer catches up.
 */
function fetchJoinedRows(ctx: RouteContext, conditions: SQL[]): JoinedRow[] {
  const rows = ctx.db
    .select({
      sessionId: sessions.id,
      title: sessions.title,
      projectDir: sessions.projectDir,
      model: sessions.resolvedModel,
      provider: sessions.provider,
      lastAt: sessions.lastAt,
      firstAt: sessions.firstAt,
      source: sessions.source,
      apiMs: sessionStats.apiMs,
      localToolMs: sessionStats.localToolMs,
      mcpMs: sessionStats.mcpMs,
      subagentMs: sessionStats.subagentMs,
      turns: sessionStats.turns,
      inputTokens: sessionStats.inputTokens,
      outputTokens: sessionStats.outputTokens,
      cacheReadTokens: sessionStats.cacheReadTokens,
      cacheCreationTokens: sessionStats.cacheCreationTokens,
      cacheCreation5mTokens: sessionStats.cacheCreation5mTokens,
      cacheCreation1hTokens: sessionStats.cacheCreation1hTokens,
      thinkingTokens: sessionStats.thinkingTokens,
      subagentTokens: sessionStats.subagentTokens,
      subagentUsage: sessionStats.subagentUsage,
      toolCalls: sessionStats.toolCalls,
      toolErrors: sessionStats.toolErrors,
      toolBreakdown: sessionStats.toolBreakdown,
      humanWaitMs: sessionStats.humanWaitMs,
      humanBreakdown: sessionStats.humanBreakdown,
      permissionBreakdown: sessionStats.permissionBreakdown,
      takenCost: sessionStats.takenCost,
    })
    .from(sessionStats)
    .innerJoin(sessions, eq(sessions.id, sessionStats.sessionId))
    .where(and(...conditions, notInArray(sessions.provider, ctx.hidden?.providers() ?? [])))
    .all();

  // `lastAt` is nullable in the schema, but every row here passed the
  // `lte(sessions.lastAt, now)` condition below, which a NULL can never
  // satisfy — so the cast is safe, not an assumption.
  return rows.map((r) => ({
    sessionId: r.sessionId,
    title: r.title,
    projectDir: r.projectDir,
    model: r.model,
    provider: r.provider,
    lastAt: r.lastAt as number,
    firstAt: r.firstAt,
    rollup: {
      apiMs: r.apiMs, localToolMs: r.localToolMs, mcpMs: r.mcpMs, subagentMs: r.subagentMs, turns: r.turns,
      inputTokens: r.inputTokens, outputTokens: r.outputTokens, cacheReadTokens: r.cacheReadTokens,
      cacheCreationTokens: r.cacheCreationTokens, cacheCreation5mTokens: r.cacheCreation5mTokens,
      cacheCreation1hTokens: r.cacheCreation1hTokens, thinkingTokens: r.thinkingTokens,
      subagentTokens: r.subagentTokens, subagentUsage: r.subagentUsage,
      toolCalls: r.toolCalls, toolErrors: r.toolErrors, toolBreakdown: r.toolBreakdown,
      humanWaitMs: r.humanWaitMs, humanBreakdown: r.humanBreakdown, permissionBreakdown: r.permissionBreakdown,
    },
    takenCost: r.takenCost,
    permissionTimed: isPermissionTimed(r.source),
  }));
}

function toWindowRow(r: JoinedRow): WindowRow {
  return {
    sessionId: r.sessionId,
    lastAt: r.lastAt,
    projectDir: r.projectDir,
    // Empty rather than the pricing/leaderboard functions ever seeing null —
    // an unresolved model prices as DEFAULT_PRICING, same as an unrecognised one.
    model: r.model ?? '',
    provider: r.provider,
    takenCost: r.takenCost,
    rollup: r.rollup,
    wallClockMs: r.firstAt !== null ? Math.max(0, r.lastAt - r.firstAt) : undefined,
    permissionTimed: r.permissionTimed,
  };
}

function rollupFromStoredRow(row: typeof sessionStats.$inferSelect): StatsRollup {
  return {
    apiMs: row.apiMs, localToolMs: row.localToolMs, mcpMs: row.mcpMs, subagentMs: row.subagentMs,
    turns: row.turns, inputTokens: row.inputTokens, outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens, cacheCreationTokens: row.cacheCreationTokens,
    cacheCreation5mTokens: row.cacheCreation5mTokens, cacheCreation1hTokens: row.cacheCreation1hTokens,
    thinkingTokens: row.thinkingTokens, subagentTokens: row.subagentTokens, subagentUsage: row.subagentUsage,
    toolCalls: row.toolCalls, toolErrors: row.toolErrors, toolBreakdown: row.toolBreakdown,
    humanWaitMs: row.humanWaitMs, humanBreakdown: row.humanBreakdown, permissionBreakdown: row.permissionBreakdown,
  };
}

/** `?timeline=summary`: the messages without their turns (see the session route). */
const TIMELINE_SUMMARY = 'summary';

export function registerStatsRoutes(app: FastifyInstance, ctx: RouteContext): void {
  const { db } = ctx;

  app.get('/api/stats/overview', (req, reply) => {
    const q = req.query as Record<string, string>;
    const window = q.window ?? '7d';
    if (!isWindowParam(window)) {
      return reply.code(400).send({ error: 'window must be 24h, 7d, 30d or all' });
    }
    const project = q.project || null;
    const model = q.model || null;
    const provider = q.provider || null;
    const now = Date.now();
    const windowMs = window === 'all' ? null : WINDOW_MS[window];
    const windowStart = windowMs === null ? null : now - windowMs;

    const conditions: SQL[] = [lte(sessions.lastAt, now)];
    if (windowStart !== null) conditions.push(gte(sessions.lastAt, windowStart));
    if (project) conditions.push(eq(sessions.projectDir, project));
    if (model) conditions.push(eq(sessions.resolvedModel, model));

    const ofAll = fetchJoinedRows(ctx, conditions).map(toWindowRow);
    const windowRows = provider ? ofAll.filter((row) => row.provider === provider) : ofAll;
    const totals = windowTotals(windowRows);

    // `all` has no "same length" window before it to compare against.
    let previousTotals: WindowTotals | null = null;
    let costDeltaPct: number | null = null;
    if (windowMs !== null && windowStart !== null) {
      const prevConditions: SQL[] = [
        gte(sessions.lastAt, windowStart - windowMs),
        lt(sessions.lastAt, windowStart),
      ];
      if (project) prevConditions.push(eq(sessions.projectDir, project));
      if (model) prevConditions.push(eq(sessions.resolvedModel, model));
      if (provider) prevConditions.push(eq(sessions.provider, provider));
      previousTotals = windowTotals(fetchJoinedRows(ctx, prevConditions).map(toWindowRow));
      // Two totals that miss different sessions do not compare.
      costDeltaPct = totals.costPartial || previousTotals.costPartial
        ? null
        : deltaVsPrevious(totals.costTotal, previousTotals.costTotal);
    }

    return {
      filters: { window, project, model, provider },
      sessionCount: windowRows.length,
      windowStart,
      windowEnd: now,
      totals,
      previousTotals,
      costDeltaPct,
      // Without the provider's own filter: this is also what there is to filter by.
      byProvider: providerStats(ofAll, (id) => ctx.runner.providers.nameOf(id)),
      daySeries: daySeries(windowRows),
      cacheRatioSeries: cacheRatioSeries(windowRows),
      toolLeaderboard: toolLeaderboard(windowRows),
    };
  });

  app.get('/api/stats/sessions/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    // The turn timeline is a fresh full-transcript (+ subagents) reparse on
    // every read, and only the surfaces that draw the waterfall — the
    // drilldown and the open quick dialog — need it. The readout row re-reads
    // on every `stats` event and shows only the rollup and cost, so it asks
    // without the flag and pays nothing for the timeline it does not use (ADR
    // `the-stats-row-reads-when-the-stats-are-written`, "What remains").
    // `summary` is the same pass without the step tree: every message with
    // its times and cost, no turns under it and no subagent rows — what the
    // quick dialog draws, and all it should be sent while it polls.
    const timelineParam = (req.query as Record<string, string>).timeline;
    const wantTimeline = timelineParam === '1' || timelineParam === TIMELINE_SUMMARY;
    const sessionRow = db
      .select({
        id: sessions.id,
        title: sessions.title,
        projectDir: sessions.projectDir,
        claudeDirId: sessions.claudeDirId,
        model: sessions.model,
        resolvedModel: sessions.resolvedModel,
        firstAt: sessions.firstAt,
        lastAt: sessions.lastAt,
        source: sessions.source,
        provider: sessions.provider,
      })
      .from(sessions)
      .where(eq(sessions.id, id))
      .get();
    if (!sessionRow) return reply.code(404).send({ error: 'not found' });

    await ctx.keptStats?.catchUp(id);
    // A session the indexer has not reached yet (freshly launched, or its
    // first pass hasn't run) has a row but no rollup — an empty one, not a 404,
    // matches the "session stats · —" empty state the drilldown must render.
    const statsRow = db.select().from(sessionStats).where(eq(sessionStats.sessionId, id)).get();
    const rollup: ServedRollup = {
      ...(statsRow ? rollupFromStoredRow(statsRow) : emptyStatsRollup()),
      permissionTimed: isPermissionTimed(sessionRow.source),
    };

    // The pricing table matches on the id the CLI actually ran, not the
    // requested value (`opus[1m]` vs `claude-opus-5`) — same as the overview.
    const pricingModel = sessionRow.resolvedModel ?? '';
    const { known, main: mainCost, subagents: subagentTotal, estimated, partial, split } =
      sessionCost(rollup, pricingModel, sessionRow.provider, statsRow?.takenCost);

    // The on-demand timeline (Ruling 7): re-read the transcript + its
    // subagent files through Task 3's helper and recompute — never the
    // stored rollup, which is what `rollup` above already is. A session with
    // no `project_dir` yet (just launched) has no file to read at all; one
    // whose provider keeps the conversation is asked for there.
    let timeline: SessionTimeline = { messages: [], subagents: [], offMessageCost: 0, unmatchedSubagentCost: 0 };
    const keeps = ctx.runner.providers.historyOf(sessionRow.provider) !== null;
    if (wantTimeline && (keeps || sessionRow.projectDir)) {
      try {
        // What Orbital sent for a harness is not a message of the user's.
        const harnessSaid = new Set(
          db.select({ uuid: harnessMessages.uuid }).from(harnessMessages)
            .where(eq(harnessMessages.sessionId, id)).all().map((r) => r.uuid),
        );
        const waits = readPermissionWaits(db, id);
        if (keeps) {
          const kept = await ctx.conversations?.kept(id);
          if (kept) timeline = timelineOfRows(kept, waits, harnessSaid);
        } else {
          const path = ctx.transcriptPath(id, sessionRow.projectDir, sessionRow.claudeDirId);
          const stats = computeStats(readSessionEntries(path), waits);
          // Priced at the model the total is priced at, so the messages and
          // `offMessageCost` add up to this pass's total (spec
          // 2026-12-21-session-stats-by-message-design § Rulings).
          timeline = buildTimeline(stats, pricingModel, readSubagentMetas(path), harnessSaid, known);
        }
        if (timelineParam === TIMELINE_SUMMARY) {
          timeline = { ...timeline, messages: timeline.messages.map((m) => ({ ...m, turns: [] })), subagents: [] };
        }
      } catch (err) {
        // Transcript missing or unreadable: the list is empty, the rest of
        // the page (stored rollup, cost) still answers. Name
        // the session so a corrupt transcript is diagnosable rather than silent.
        console.warn(`stats: could not read timeline for session ${id}:`, err);
      }
    }

    return {
      session: {
        id: sessionRow.id,
        title: sessionRow.title,
        projectDir: sessionRow.projectDir,
        model: sessionRow.model,
        resolvedModel: sessionRow.resolvedModel,
        firstAt: sessionRow.firstAt,
        lastAt: sessionRow.lastAt,
        turns: rollup.turns,
      },
      rollup,
      cost: {
        uncachedInput: mainCost.uncachedInput,
        cacheRead: mainCost.cacheRead,
        cacheWrite: mainCost.cacheWrite,
        output: mainCost.output,
        mainTotal: mainCost.total,
        subagentTotal,
        total: mainCost.total + subagentTotal,
        // False where the session's provider has no known price: the zeros above are then no amount.
        known,
        estimated: estimated > 0,
        partial,
        split,
      },
      messages: timeline.messages,
      subagents: timeline.subagents,
      offMessageCost: timeline.offMessageCost,
      unmatchedSubagentCost: timeline.unmatchedSubagentCost,
    };
  });
}
