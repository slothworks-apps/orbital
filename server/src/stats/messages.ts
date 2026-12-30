import { commandInvocation, isInterruptMarker, splitUserText, withoutComposerContext, type TranscriptEntry } from '../transcript/parser.js';
import { cutLine, type SessionStats, type TurnSegment } from './compute.js';
import { costOfSubagentUsage, costOfUsage } from './pricing.js';
import { MESSAGE_EXCERPT_MAX_CHARS } from './constants.js';
import type { SubagentMeta } from './transcript.js';

/**
 * A human prompt on the live branch and every turn up to the next one (spec
 * 2026-12-21-session-stats-by-message-design § What a message is).
 */
export interface StatsMessage {
  /** The prompt's entry uuid; '' for the leading group. */
  uuid: string;
  /** 'leading' = turns before the first human prompt. */
  kind: 'prompt' | 'leading';
  /** When the prompt was sent; the first turn's start for the leading group. */
  at: number | null;
  /** First non-empty line, cut; '' when the prompt had no text. */
  text: string;
  apiMs: number;
  localToolMs: number;
  mcpMs: number;
  subagentMs: number;
  /** Sum of its turns' costs. */
  cost: number;
  /** What its last turn put in front of the model. */
  contextTokens: number;
  /** Compactions that happened during this message. */
  compactions: number;
  turns: TurnSegment[];
}

/** One subagent call on the live branch, nested agents it spawned rolled in. */
export interface StatsSubagentRun {
  useId: string;
  description: string;
  agentType: string;
  /** The dispatching call's run, permission wait cut out, as in `toolBreakdown`. */
  ms: number;
  /** Its own sidechain usage, and its nested agents', each at its own model's price. */
  cost: number;
}

export interface SessionTimeline {
  messages: StatsMessage[];
  subagents: StatsSubagentRun[];
  /**
   * Usage that belongs to no message: main-chain turns off the live branch,
   * and subagent runs that match no call on it. With the messages it adds up
   * to the pass's total.
   */
  offMessageCost: number;
  /** The part of `offMessageCost` that is subagent runs matching no call. */
  unmatchedSubagentCost: number;
}

/**
 * What a prompt reads as in the list, or null when nobody typed it and it
 * should not open a message of its own: an interrupt marker, a background
 * agent's notification, a local command's echoed output. A slash command
 * reads as its name and arguments; a prompt with only an image or a file reads
 * as ''.
 */
export function promptExcerpt(entry: TranscriptEntry): string | null {
  const content = entry.message?.content;
  let text = '';
  let attachment = false;
  if (typeof content === 'string') text = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (typeof block !== 'object' || block === null) continue;
      if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
      else attachment = true;
    }
    text = parts.join('\n');
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('<task-notification>') || isInterruptMarker(trimmed)) return null;
  const own = withoutComposerContext(text);
  // Only what the composer put around the words (files, a selection): still a
  // message the user sent, with nothing to read as its text.
  if (own.trim() === '' && trimmed !== '') attachment = true;
  const line = splitUserText(own).text || commandInvocation(own);
  if (!line && !attachment) return null;
  return cutLine(line, MESSAGE_EXCERPT_MAX_CHARS);
}

/**
 * How long a subagent ran. A foreground agent's call spans its whole run, with
 * the permission waits already cut out. A background agent's call is answered
 * at launch, so its run is read off its own sidechain, less the same waits:
 * for a foreground agent that is never more than the call, so the longer of
 * the two is right for both.
 */
function runMs(call: TurnSegment['tools'][number] | undefined, sidechainMs: number): number {
  return Math.max(call?.ms ?? 0, sidechainMs - (call?.waitMs ?? 0));
}

function timestampOf(entry: TranscriptEntry): number | null {
  if (typeof entry.timestamp !== 'string') return null;
  const t = Date.parse(entry.timestamp);
  return Number.isNaN(t) ? null : t;
}

/**
 * The top-level `Agent` call a sidechain's agent rolls up to: its own when it
 * was dispatched from the live main chain, else its parent's, up the
 * `parentAgentId` chain (or, without one, the agent whose sidechain holds its
 * `toolUseId`). Null when the chain breaks — no meta, a call off the live
 * branch, a cycle.
 */
function topLevelCall(
  agentId: string,
  metas: ReadonlyMap<string, SubagentMeta>,
  toolOwner: ReadonlyMap<string, string>,
  dispatched: ReadonlySet<string>,
): string | null {
  const seen = new Set<string>();
  let id = agentId;
  while (id && !seen.has(id)) {
    seen.add(id);
    const meta = metas.get(id);
    if (!meta) return null;
    if (dispatched.has(meta.toolUseId)) return meta.toolUseId;
    id = meta.parentAgentId || toolOwner.get(meta.toolUseId) || '';
  }
  return null;
}

/**
 * Groups a stats pass's turns into the user's messages and prices them: each
 * turn's model call at `model` (the session's resolved model, as its total
 * is), plus the subagent runs it dispatched at their own models. Messages and
 * `offMessageCost` together add up to `costOf(rollup, model).total +
 * costOfSubagentUsage(rollup.subagentUsage)` of the same pass.
 *
 * `notTheUsers` holds the uuids of user entries that are not the user's words
 * — what Orbital sent on a harness's account (`harness_messages`). They open
 * no message: their turns stay with the message the user sent before them.
 */
export function buildTimeline(
  stats: SessionStats,
  model: string,
  metas: ReadonlyMap<string, SubagentMeta> = new Map(),
  notTheUsers: ReadonlySet<string> = new Set(),
  /** False for a session without a known price (`sessionCost`): every cost is zero, as its total is. */
  priced = true,
): SessionTimeline {
  const usageCost = priced ? costOfUsage : () => 0;
  const subagentCost = priced ? costOfSubagentUsage : () => 0;
  const { trace } = stats;
  const dispatched = new Set(trace.dispatches.map((d) => d.useId));

  const runCost = new Map<string, number>();
  const rewoundCost = usageCost(trace.offBranchUsage, model);
  let unmatchedSubagentCost = 0;
  for (const [agentId, usage] of trace.sidechainUsage) {
    const cost = subagentCost(usage);
    const call = topLevelCall(agentId, metas, trace.sidechainToolOwner, dispatched);
    if (call) runCost.set(call, (runCost.get(call) ?? 0) + cost);
    else unmatchedSubagentCost += cost;
  }

  const dispatchedCost = new Map<number, number>();
  for (const d of trace.dispatches) {
    dispatchedCost.set(d.turnIndex, (dispatchedCost.get(d.turnIndex) ?? 0) + (runCost.get(d.useId) ?? 0));
  }
  const turns = stats.turns.map((t, i) => ({
    ...t,
    cost: (trace.turnUsage[i] ? usageCost(trace.turnUsage[i], model) : 0) + (dispatchedCost.get(i) ?? 0),
  }));

  // Where each message starts: by turn for its turns, by entry index for the
  // compactions, which can fall between turns.
  const starts: Array<{ index: number; turnStart: number; head: Pick<StatsMessage, 'uuid' | 'kind' | 'at' | 'text'> }> = [];
  for (const p of trace.prompts) {
    if (p.entry.uuid && notTheUsers.has(p.entry.uuid)) continue;
    const text = promptExcerpt(p.entry);
    if (text === null) continue;
    starts.push({
      index: p.index,
      turnStart: p.turnStart,
      head: { uuid: p.entry.uuid ?? '', kind: 'prompt', at: timestampOf(p.entry), text },
    });
  }
  if (turns.length > 0 && (starts.length === 0 || starts[0].turnStart > 0)) {
    starts.unshift({
      index: -1,
      turnStart: 0,
      head: { uuid: '', kind: 'leading', at: turns[0].startTs || null, text: '' },
    });
  }

  const messages: StatsMessage[] = starts.map((start, i) => {
    const next = starts[i + 1];
    const own = turns.slice(start.turnStart, next ? next.turnStart : turns.length);
    const message: StatsMessage = {
      ...start.head,
      apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, cost: 0, contextTokens: 0,
      compactions: trace.compactions.filter((c) => c > start.index && (!next || c < next.index)).length,
      turns: own,
    };
    for (const t of own) {
      message.apiMs += t.apiMs;
      message.cost += t.cost;
      for (const tool of t.tools) {
        if (tool.kind === 'local') message.localToolMs += tool.ms;
        else if (tool.kind === 'mcp') message.mcpMs += tool.ms;
        else if (tool.kind === 'subagent') message.subagentMs += tool.ms;
      }
      const context = t.tokens.input + t.tokens.cacheRead + t.tokens.cacheCreation;
      if (context > 0) message.contextTokens = context;
    }
    return message;
  });

  const metaByCall = new Map<string, SubagentMeta>();
  /** How long the agent a call started ran, by the call's `tool_use` id. */
  const spanByCall = new Map<string, number>();
  for (const [agentId, meta] of metas) {
    if (!meta.toolUseId) continue;
    metaByCall.set(meta.toolUseId, meta);
    const active = trace.sidechainActiveMs.get(agentId);
    if (active) spanByCall.set(meta.toolUseId, active);
  }
  const subagents: StatsSubagentRun[] = trace.dispatches.map((d) => {
    const meta = metaByCall.get(d.useId);
    return {
      useId: d.useId,
      description: d.description || meta?.description || '',
      agentType: d.agentType || meta?.agentType || '',
      ms: runMs(turns[d.turnIndex]?.tools.find((t) => t.useId === d.useId), spanByCall.get(d.useId) ?? 0),
      cost: runCost.get(d.useId) ?? 0,
    };
  });

  return { messages, subagents, offMessageCost: rewoundCost + unmatchedSubagentCost, unmatchedSubagentCost };
}
