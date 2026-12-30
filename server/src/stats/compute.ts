import { shellCommandOf, toolActionOf, type ToolAction } from '@orbital/shared/toolActions';
import { foldedUserEntry, type TranscriptEntry, type TranscriptUsage } from '../transcript/parser.js';
import { isHumanPrompt, liveBranch } from '../transcript/liveBranch.js';
import type { RawUsage } from './pricing.js';
import {
  HIST_BUCKET_BOUNDS_MS,
  HIST_BUCKET_COUNT,
  TOOL_LABEL_MAX_CHARS,
} from './constants.js';

export interface SessionStats {
  rollup: StatsRollup;
  /** Derived on demand for the session page and the quick dialog; never stored. */
  turns: TurnSegment[];
  /** What grouping the turns into messages needs beside them (`stats/messages.ts`); never stored. */
  trace: TimelineTrace;
}

/**
 * The raw material `buildTimeline` groups and prices. Kept off the wire: the
 * response carries only what is derived from it.
 */
export interface TimelineTrace {
  /** Each turn's usage, index for index with `turns` — the 5m/1h split pricing needs. */
  turnUsage: RawUsage[];
  /**
   * Human prompts on the live branch: the entry, its index in `entries` and
   * how many turns came before it.
   */
  prompts: Array<{ index: number; turnStart: number; entry: TranscriptEntry }>;
  /** Each compaction on the live branch, by its index in `entries`. */
  compactions: number[];
  /** Main-chain usage off the live branch — billed, but in no turn. */
  offBranchUsage: RawUsage;
  /**
   * Every subagent call on the live branch, finished or not, in dispatch
   * order: a running agent is already spending, and its cost belongs to the
   * turn that started it.
   */
  dispatches: Array<{ useId: string; turnIndex: number; description: string; agentType: string }>;
  /** Sidechain usage by the sidechain entry's `agentId` ('' when it has none), then by model. */
  sidechainUsage: Map<string, Record<string, SubagentModelUsage>>;
  /** The agent whose sidechain holds each sidechain `tool_use` id — how a nested call finds its parent. */
  sidechainToolOwner: Map<string, string>;
  /**
   * How long each agent's sidechain was at work, by `agentId`: what a
   * background agent's dispatching call (answered at launch) does not say.
   * The time between its entries, less the gap in front of every prompt after
   * the first — an agent resumed an hour later did not run for that hour.
   */
  sidechainActiveMs: Map<string, number>;
}

export interface StatsRollup {
  apiMs: number;
  localToolMs: number;
  mcpMs: number;
  subagentMs: number;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  cacheCreation5mTokens: number;
  cacheCreation1hTokens: number;
  thinkingTokens: number;
  subagentTokens: number;
  /**
   * Sidechain usage, per the subagent's own model id (Ruling 11: subagents
   * often run a cheaper model than the parent session, so pricing the sum
   * under the parent's model would misprice it). `subagentTokens` above
   * stays the flat display sum; this is the priceable breakdown.
   */
  subagentUsage: Record<string, SubagentModelUsage>;
  toolCalls: number;
  toolErrors: number;
  toolBreakdown: Record<string, ToolStat>;
  /**
   * Time the session sat waiting on the user inside tool calls: the
   * `human` tools' runs (`toolKind`) plus every recorded permission wait.
   * Never part of the four work categories above (spec 2026-09-30-human-wait-tools-design).
   */
  humanWaitMs: number;
  /** The `human` tools' runs, which `toolBreakdown` and `toolCalls` never see. */
  humanBreakdown: Record<string, ToolStat>;
  /**
   * Permission waits keyed by the prompted tool's name; `ms` and `buckets` are
   * the wait, not the tool, and `errors` counts prompts that were not allowed.
   */
  permissionBreakdown: Record<string, ToolStat>;
}

export type PermissionOutcome = 'allowed' | 'denied' | 'aborted';

/**
 * One permission prompt the runner parked and settled, as `permission_waits`
 * stores it (ADR `permission-waits-are-measured-by-the-runner-only`).
 */
export interface PermissionWait {
  /** The prompted tool's `tool_use` id — a sidechain one for a subagent's prompt. */
  toolUseId: string;
  /**
   * The main-chain `Agent` call whose subagent raised the prompt, however deep
   * the subagent was nested; null for the main loop's own prompt, and for a
   * subagent's the runner could not place.
   */
  agentToolUseId: string | null;
  /** The name the runner was asked about — the fallback when the transcript lacks the tool_use. */
  toolName: string;
  shownAt: number;
  answeredAt: number;
  outcome: PermissionOutcome;
}

export interface SubagentModelUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  cacheCreation5m: number;
  cacheCreation1h: number;
}

export interface ToolStat {
  calls: number;
  errors: number;
  ms: number;
  resultChars: number;
  /** Duration histogram over HIST_BUCKET_BOUNDS_MS, length HIST_BUCKET_COUNT. */
  buckets: number[];
}

export type ToolKind = 'local' | 'mcp' | 'subagent' | 'human';

export interface TurnSegment {
  /** Synthetic `turn-<index>` when the entry predates `requestId`. */
  requestId: string;
  /**
   * The uuid of the assistant entry that opened the turn — its key in the
   * session page's list. Empty for an entry that has none.
   */
  uuid: string;
  startTs: number;
  apiMs: number;
  tokens: { input: number; output: number; cacheRead: number; cacheCreation: number };
  /**
   * USD: the turn's model call plus the subagent runs it dispatched. Zero out
   * of `computeStats`, which knows no model; `buildTimeline` prices it.
   */
  cost: number;
  tools: Array<{
    name: string;
    kind: ToolKind;
    ms: number;
    isError: boolean;
    resultChars: number;
    /** The tool_use block id, so the UI can link into the transcript. */
    useId: string;
    /** A short name for what the call did; see `toolLabel`. Absent when the input carries none. */
    label?: string;
    /**
     * The permission wait cut out of `ms`, when there was one: the prompt on
     * this call, or for an `Agent` call the prompts its subagent raised.
     */
    waitMs?: number;
  }>;
}

/** A dispatched tool_use still waiting for its result. */
interface PendingUse {
  name: string;
  label: string;
  ts: number | null;
  turnIndex: number;
}

export function emptyRollup(): StatsRollup {
  return {
    apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, turns: 0,
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0,
    cacheCreation5mTokens: 0, cacheCreation1hTokens: 0, thinkingTokens: 0, subagentTokens: 0,
    subagentUsage: {},
    toolCalls: 0, toolErrors: 0, toolBreakdown: {},
    humanWaitMs: 0, humanBreakdown: {}, permissionBreakdown: {},
  };
}

export function emptyToolStat(): ToolStat {
  return { calls: 0, errors: 0, ms: 0, resultChars: 0, buckets: new Array(HIST_BUCKET_COUNT).fill(0) };
}

function timestampOf(entry: TranscriptEntry): number | null {
  if (typeof entry.timestamp !== 'string') return null;
  const t = Date.parse(entry.timestamp);
  return Number.isNaN(t) ? null : t;
}

function blocksOf(entry: TranscriptEntry): Array<Record<string, unknown>> {
  const content = entry.message?.content;
  if (!Array.isArray(content)) return [];
  return content.filter((b): b is Record<string, unknown> => typeof b === 'object' && b !== null);
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/** Transcripts hold whatever a tool returned; a value that cannot serialize measures 0. */
function serializedLength(value: unknown): number {
  if (typeof value === 'string') return value.length;
  if (value === undefined || value === null) return 0;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

/** The first non-empty line of `text`, cut to `max` characters with an ellipsis. */
export function cutLine(text: string, max: number): string {
  const line = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A tool call's short label (spec 2026-12-21-session-stats-by-message-design
 * § A step's label): `Bash` its description, else the start of its command; a
 * file tool the file's base name; a subagent its description. Empty when the
 * input has none of these — the input is whatever the CLI wrote, so nothing
 * here may assume a shape.
 */
export const toolLabel = (name: string, input: unknown): string => actionLabel(toolActionOf(name, input), input);

/** The same of a call whose provider says what it does. */
export function actionLabel(action: ToolAction, input: unknown): string {
  if (typeof input !== 'object' || input === null) return '';
  const { description } = input as Record<string, unknown>;
  let raw = '';
  if (action.kind === 'shell') raw = (typeof description === 'string' && description) || (shellCommandOf(input) ?? '');
  else if (action.kind === 'read' || action.kind === 'edit') raw = action.path?.split(/[\\/]/).pop() ?? '';
  else if (action.kind === 'subagent') raw = action.description ?? '';
  return cutLine(raw, TOOL_LABEL_MAX_CHARS);
}

function emptyUsage(): RawUsage {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0 };
}

function addUsage(to: RawUsage, u: ReturnType<typeof usageTokens>): void {
  to.input += u.input;
  to.output += u.output;
  to.cacheRead += u.cacheRead;
  to.cacheCreation += u.cacheCreation;
  to.cacheCreation5m += u.creation5m;
  to.cacheCreation1h += u.creation1h;
}

/**
 * How a tool's time is counted. `human` is a question or a plan approval: the
 * gap to its result is the user answering, not work, so it is human wait and
 * never tool time (spec 2026-09-30-human-wait-tools-design).
 */
export function toolKind(name: string): ToolKind {
  const { kind } = toolActionOf(name);
  if (kind === 'subagent' || kind === 'mcp') return kind;
  return kind === 'question' || kind === 'plan' ? 'human' : 'local';
}

/** Index of the bucket a duration falls in: each bound opens the bucket above it. */
export function histogramBucket(ms: number): number {
  let i = 0;
  while (i < HIST_BUCKET_BOUNDS_MS.length && ms >= HIST_BUCKET_BOUNDS_MS[i]) i++;
  return i;
}

function usageTokens(usage: TranscriptUsage | undefined) {
  const creation = usage?.cache_creation;
  return {
    input: num(usage?.input_tokens),
    output: num(usage?.output_tokens),
    cacheRead: num(usage?.cache_read_input_tokens),
    cacheCreation: num(usage?.cache_creation_input_tokens),
    creation5m: num(creation?.ephemeral_5m_input_tokens),
    creation1h: num(creation?.ephemeral_1h_input_tokens),
    thinking: num(usage?.output_tokens_details?.thinking_tokens),
  };
}

/**
 * The whole stats layer in one pass over a parsed transcript: the rollup the
 * indexer stores and the per-turn timeline the drilldown asks for on demand.
 * Pure — no DB, no I/O — and it never throws: a transcript half-written or
 * from an older CLI degrades to partial numbers.
 *
 * A turn is the run of consecutive assistant entries sharing one `requestId`
 * (the CLI writes one entry per content block and repeats the usage on each,
 * so usage is counted once per request). Sidechain entries belong to a
 * subagent: their time is already covered by the parent's dispatching tool
 * run, so they only contribute `subagentTokens` (the flat display sum) and
 * `subagentUsage` (the same tokens, broken down by the subagent's own model
 * id, for pricing — Ruling 11).
 *
 * Main-chain entries off the live branch (a rewind's abandoned turns, an
 * interrupt's dangling call) were billed all the same, so their usage counts
 * toward the token totals; they open no turn, run no tool and time nothing,
 * so turns, tools and time cover the live branch only (spec
 * 2026-09-29-rewind-design § After a rewind is sent).
 *
 * Human wait stays out of work time (spec 2026-09-30-human-wait-tools-design).
 * A `human` tool's run is the user answering, so it goes to `humanWaitMs`
 * and `humanBreakdown` and nowhere else. Each of `permissionWaits` is cut out
 * of the prompted tool's run, or for a subagent's prompt out of the
 * dispatching `Agent` run — the run a sidechain tool's time is counted in.
 *
 * `rollupOnly` is for a caller that keeps the rollup and throws the turns
 * away (the indexer, the live recompute): it skips the steps' labels, which
 * cost a pass over every tool call's input and only the timeline shows.
 */
export function computeStats(
  entries: TranscriptEntry[],
  permissionWaits: PermissionWait[] = [],
  rollupOnly = false,
): SessionStats {
  const rollup = emptyRollup();
  const turns: TurnSegment[] = [];
  const trace: TimelineTrace = {
    turnUsage: [],
    prompts: [],
    compactions: [],
    offBranchUsage: emptyUsage(),
    dispatches: [],
    sidechainUsage: new Map(),
    sidechainToolOwner: new Map(),
    sidechainActiveMs: new Map(),
  };
  const pending = new Map<string, PendingUse>();
  const countedRequests = new Set<string>();
  const countedSidechainRequests = new Set<string>();
  const live = new Set(liveBranch(entries));
  /** The last timestamp seen in each agent's sidechain, for `sidechainActiveMs`. */
  const sidechainLastTs = new Map<string, number>();
  /** Permission wait to cut out of each main-chain tool run, by its tool_use id. */
  const waitByUse = bankPermissionWaits(permissionWaits, permissionWaits.length > 0 ? toolNamesIn(entries) : () => undefined, rollup);

  /**
   * Banks a request's usage in the totals, once per request; the tokens it
   * added, or null when the request was already banked.
   */
  const bankUsage = (key: string, entry: TranscriptEntry) => {
    if (countedRequests.has(key)) return null;
    countedRequests.add(key);
    const u = usageTokens(entry.message?.usage);
    rollup.inputTokens += u.input;
    rollup.outputTokens += u.output;
    rollup.cacheReadTokens += u.cacheRead;
    rollup.cacheCreationTokens += u.cacheCreation;
    rollup.cacheCreation5mTokens += u.creation5m;
    rollup.cacheCreation1hTokens += u.creation1h;
    rollup.thinkingTokens += u.thinking;
    return u;
  };

  /**
   * Where the next turn's API wait is measured from: the last main-chain entry
   * of any kind. A user entry (a human prompt or a tool_result) is when the
   * request went out; an assistant entry is when the previous response's last
   * token landed. Both must advance it, or two turns with nothing between them
   * — every turn on the no-requestId fallback path — measure the same gap
   * twice and the lanes climb past wall-clock.
   */
  let lastAnchorTs: number | null = null;
  let openTurnKey: string | null = null;

  /**
   * A tool_result closes the run its tool_use opened. A tool_use with no
   * result — an aborted turn — is left in `pending` and counts for nothing,
   * neither as a call nor as time.
   */
  const closeToolRun = (
    entry: TranscriptEntry,
    block: Record<string, unknown>,
    endTs: number | null,
  ) => {
    const useId = typeof block.tool_use_id === 'string' ? block.tool_use_id : '';
    const use = pending.get(useId);
    if (!use) return;
    pending.delete(useId);

    // Both ends are needed for a duration. Without them the call still counts,
    // but it must not enter the histogram: a phantom sub-first-bound sample
    // would vote "fast" in the p50 the window-level slow-mcp rule reads.
    const startTs = use.ts;
    const timed = startTs !== null && endTs !== null;
    const rawMs = timed ? Math.max(0, endTs - startTs) : 0;
    // Clamped at the run: the runner's clock is not the transcript's, and a
    // wait must never leave a negative duration behind.
    const waitMs = Math.min(rawMs, waitByUse.get(useId) ?? 0);
    const ms = rawMs - waitMs;
    const isError = block.is_error === true;
    // The payload lives on the entry, not the block — the CLI never puts more
    // than one tool_result in an entry, so the two line up.
    const resultChars = serializedLength(entry.toolUseResult);
    const kind = toolKind(use.name);

    if (kind === 'human') {
      // The user answering, not work: no call, no error, no tool time — and no
      // ToolRun, since a rejected plan is not a failing tool.
      rollup.humanWaitMs += ms;
      const stat = (rollup.humanBreakdown[use.name] ??= emptyToolStat());
      stat.calls++;
      if (isError) stat.errors++;
      stat.ms += ms;
      stat.resultChars += resultChars;
      if (timed) stat.buckets[histogramBucket(ms)]++;
      turns[use.turnIndex]?.tools.push({
        name: use.name, kind, ms, isError, resultChars, useId,
        ...(use.label ? { label: use.label } : {}),
      });
      return;
    }

    rollup.toolCalls++;
    if (isError) rollup.toolErrors++;
    if (kind === 'subagent') rollup.subagentMs += ms;
    else if (kind === 'mcp') rollup.mcpMs += ms;
    else rollup.localToolMs += ms;

    const stat = (rollup.toolBreakdown[use.name] ??= emptyToolStat());
    stat.calls++;
    if (isError) stat.errors++;
    stat.ms += ms;
    stat.resultChars += resultChars;
    if (timed) stat.buckets[histogramBucket(ms)]++;

    turns[use.turnIndex]?.tools.push({
      name: use.name, kind, ms, isError, resultChars, useId,
      ...(use.label ? { label: use.label } : {}),
      ...(waitMs > 0 ? { waitMs } : {}),
    });
  };

  entries.forEach((entry, index) => {
    if (entry.isSidechain) {
      const agentId = typeof entry.agentId === 'string' ? entry.agentId : '';
      const at = timestampOf(entry);
      if (at !== null) {
        const last = sidechainLastTs.get(agentId);
        // A prompt opens a stretch of work; the wait in front of it is not one.
        const resumed = entry.type === 'user' && !blocksOf(entry).some((b) => b.type === 'tool_result');
        if (last !== undefined && !resumed && at > last) {
          trace.sidechainActiveMs.set(agentId, (trace.sidechainActiveMs.get(agentId) ?? 0) + (at - last));
        }
        sidechainLastTs.set(agentId, at);
      }
      if (entry.type !== 'assistant') return;
      for (const block of blocksOf(entry)) {
        if (block.type === 'tool_use' && typeof block.id === 'string') trace.sidechainToolOwner.set(block.id, agentId);
      }
      const key = entry.requestId || `sidechain-${index}`;
      if (countedSidechainRequests.has(key)) return;
      countedSidechainRequests.add(key);
      const u = usageTokens(entry.message?.usage);
      rollup.subagentTokens += u.input + u.output + u.cacheRead + u.cacheCreation;
      // Empty string when the entry carries no model — pricing falls back to
      // DEFAULT_PRICING for that bucket the same way an unrecognised id does.
      const model = typeof entry.message?.model === 'string' ? entry.message.model : '';
      const usage = (rollup.subagentUsage[model] ??= {
        input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0,
      });
      usage.input += u.input;
      usage.output += u.output;
      usage.cacheRead += u.cacheRead;
      usage.cacheCreation += u.cacheCreation;
      usage.cacheCreation5m += u.creation5m;
      usage.cacheCreation1h += u.creation1h;
      const perAgent = trace.sidechainUsage.get(agentId) ?? {};
      trace.sidechainUsage.set(agentId, perAgent);
      const agentUsage = (perAgent[model] ??= {
        input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0,
      });
      addUsage(agentUsage, u);
      return;
    }

    if (!live.has(entry)) {
      if (entry.type === 'assistant') {
        const u = bankUsage(entry.requestId || `turn-${index}`, entry);
        if (u) addUsage(trace.offBranchUsage, u);
      }
      return;
    }

    if (entry.type === 'system' && entry.subtype === 'compact_boundary') {
      trace.compactions.push(index);
      return;
    }

    if (entry.type === 'user') {
      openTurnKey = null;
      if (isHumanPrompt(entry)) trace.prompts.push({ index, turnStart: turns.length, entry });
      const ts = timestampOf(entry);
      if (ts !== null) lastAnchorTs = ts;
      for (const block of blocksOf(entry)) {
        if (block.type !== 'tool_result') continue;
        closeToolRun(entry, block, ts);
      }
      return;
    }

    // A message sent mid-turn, which the CLI writes as an attachment and no
    // `user` entry: a prompt as the transcript shows it, so a message here too.
    const folded = foldedUserEntry(entry);
    if (folded) {
      if (isHumanPrompt(folded.entry)) trace.prompts.push({ index, turnStart: turns.length, entry: folded.entry });
      return;
    }

    if (entry.type !== 'assistant') return;

    const ts = timestampOf(entry);
    const key = entry.requestId || `turn-${index}`;
    if (key !== openTurnKey) {
      openTurnKey = key;
      const apiMs = ts !== null && lastAnchorTs !== null ? Math.max(0, ts - lastAnchorTs) : 0;
      rollup.apiMs += apiMs;
      const tokens = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
      const usage = emptyUsage();
      // A repeated requestId (never seen in practice) still opens a segment,
      // but its usage was already banked and must not count twice.
      const u = bankUsage(key, entry);
      if (u) {
        tokens.input = u.input;
        tokens.output = u.output;
        tokens.cacheRead = u.cacheRead;
        tokens.cacheCreation = u.cacheCreation;
        addUsage(usage, u);
      }
      turns.push({ requestId: key, uuid: entry.uuid ?? '', startTs: ts ?? 0, apiMs, tokens, cost: 0, tools: [] });
      trace.turnUsage.push(usage);
    }

    const turnIndex = turns.length - 1;
    for (const block of blocksOf(entry)) {
      if (block.type !== 'tool_use') continue;
      const id = typeof block.id === 'string' ? block.id : '';
      const name = typeof block.name === 'string' ? block.name : '';
      // A block missing either is unusable: no id means no result can ever be
      // matched to it, and no name means no lane and no leaderboard row.
      if (!id || !name) continue;
      pending.set(id, { name, label: rollupOnly ? '' : toolLabel(name, block.input), ts, turnIndex });
      const action = toolActionOf(name, block.input);
      if (action.kind === 'subagent') {
        trace.dispatches.push({
          useId: id,
          turnIndex,
          description: action.description ?? '',
          agentType: action.agentType ?? '',
        });
      }
    }

    if (ts !== null) lastAnchorTs = ts;
  });

  rollup.turns = turns.length;
  return { rollup, turns, trace };
}

/** The tools' names as the transcript wrote them, sidechains included: a subagent's tool_use lives only there. */
function toolNamesIn(entries: TranscriptEntry[]): (toolUseId: string) => string | undefined {
  const names = new Map<string, string>();
  for (const entry of entries) {
    if (entry.type !== 'assistant') continue;
    for (const block of blocksOf(entry)) {
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        names.set(block.id, block.name);
      }
    }
  }
  return (toolUseId) => names.get(toolUseId);
}

/**
 * Banks every permission wait in `humanWaitMs` and `permissionBreakdown`, and
 * returns how much to cut out of each main-chain tool run: the prompted call's
 * own for a main-loop prompt, the dispatching `Agent` call's for a subagent's.
 * A wait is banked whether or not its run is ever found — the user waited all
 * the same. `nameOf` is the prompted tool's name as the conversation has it.
 */
export function bankPermissionWaits(
  waits: PermissionWait[],
  nameOf: (toolUseId: string) => string | undefined,
  rollup: StatsRollup,
): Map<string, number> {
  const cut = new Map<string, number>();
  for (const wait of waits) {
    const ms = Math.max(0, wait.answeredAt - wait.shownAt);
    rollup.humanWaitMs += ms;
    const stat = (rollup.permissionBreakdown[nameOf(wait.toolUseId) || wait.toolName] ??= emptyToolStat());
    stat.calls++;
    if (wait.outcome !== 'allowed') stat.errors++;
    stat.ms += ms;
    stat.buckets[histogramBucket(ms)]++;
    const target = wait.agentToolUseId ?? wait.toolUseId;
    cut.set(target, (cut.get(target) ?? 0) + ms);
  }
  return cut;
}
