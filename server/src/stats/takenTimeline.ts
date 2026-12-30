import { actionOf } from '@orbital/shared/toolActions';
import type { ResponseUsage } from '../providers/types.js';
import type { ChatMessage } from '../types.js';
import { emptyRollup, bankPermissionWaits, actionLabel, type PermissionWait, type TurnSegment } from './compute.js';
import { promptExcerpt, type SessionTimeline, type StatsMessage, type StatsSubagentRun } from './messages.js';
import { countedAs, runMsOf, timeOf } from './taken.js';

/**
 * The messages `buildTimeline` makes of a transcript, made of a conversation a
 * provider keeps: its rows say what was done and when, and its driver what
 * each answer took. The two name each other nowhere but by their time.
 */

/** A conversation read whole. */
export interface KeptConversation {
  /** Oldest first. */
  rows: ChatMessage[];
  /** The ids of its turns, where the provider has any: an answer of another turn was taken back since. */
  turns: ReadonlySet<string> | null;
  /** Null where the provider did not write down what the answers took. */
  responses: ResponseUsage[] | null;
  /** The provider has nothing of it (`HistoryPage.gone`). */
  gone?: boolean;
}

/** An answer of the model, and what is told of it. */
interface Step {
  segment: TurnSegment;
  /** What begins until then is this answer's: from there on the model worked at the next one. */
  until: number;
}

interface Group {
  message: StatsMessage;
  steps: Step[];
}

/** The rows time passes between: the rest is said beside the conversation. */
const WORK: ReadonlySet<ChatMessage['role']> = new Set(['user', 'assistant', 'thinking', 'tool_use', 'tool_result']);

const NO_TOKENS = { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };

function lastOf<T>(all: readonly T[], is: (one: T) => boolean): T | undefined {
  for (let i = all.length - 1; i >= 0; i--) if (is(all[i])) return all[i];
  return undefined;
}

const responseTime = ({ at }: ResponseUsage): number => (at === null ? Number.NaN : Date.parse(at));

function promptText(row: ChatMessage): string | null {
  const content = [{ type: 'text', text: row.text ?? '' }, ...(row.images ?? []).map(() => ({ type: 'image' }))];
  return promptExcerpt({ type: 'user', message: { role: 'user', content } });
}

const messageOf = (head: Pick<StatsMessage, 'uuid' | 'kind' | 'at' | 'text'>): Group => ({
  message: { ...head, apiMs: 0, localToolMs: 0, mcpMs: 0, subagentMs: 0, cost: 0, contextTokens: 0, compactions: 0, turns: [] },
  steps: [],
});

/** `notTheUsers`: the messages Orbital wrote for a harness. They open none of their own. */
export function timelineOfRows(
  { rows, turns, responses }: KeptConversation, waits: PermissionWait[], notTheUsers: ReadonlySet<string> = new Set(),
): SessionTimeline {
  // Every row with the message it came after.
  const groups: Group[] = [];
  const placed: { row: ChatMessage; group: Group }[] = [];
  for (const row of rows) {
    const text = row.role === 'user' && !(row.uuid && notTheUsers.has(row.uuid)) ? promptText(row) : null;
    if (text !== null) groups.push(messageOf({ uuid: row.uuid ?? row.id, kind: 'prompt', at: timeOf(row), text }));
    else if (groups.length === 0) groups.push(messageOf({ uuid: '', kind: 'leading', at: timeOf(row), text: '' }));
    placed.push({ row, group: groups.at(-1)! });
  }

  const groupAt = (at: number): Group | undefined => lastOf(groups, ({ message }) => (message.at ?? -Infinity) <= at) ?? groups[0];
  /** When a call had its answer, or the user wrote: the model worked from there. */
  const handedOver = rows.flatMap((row) => (row.role === 'tool_result' || row.role === 'user' ? timeOf(row) ?? [] : [])).sort((a, b) => a - b);

  const own = (responses ?? []).filter(({ by, turn }) => by === 'session' && (turns === null || turn === null || turns.has(turn)));
  own.forEach((response, i) => {
    const at = responseTime(response);
    const group = groupAt(at);
    if (!group) return;
    const { tokens, cost, id } = response;
    const next = own[i + 1];
    const nextAt = next ? responseTime(next) : Infinity;
    group.steps.push({
      until: next ? Math.max(at, lastOf(handedOver, (time) => time <= nextAt) ?? at) : Infinity,
      segment: {
        requestId: id, uuid: '', startTs: Number.isNaN(at) ? 0 : at, apiMs: 0, cost: cost?.usd ?? 0, tools: [],
        tokens: { input: tokens.input, output: tokens.output, cacheRead: tokens.cachedInput, cacheCreation: tokens.cacheWrite },
      },
    });
  });

  /** The answer a row is a part of. One nobody wrote down, or that never came to its end, has a step without tokens. */
  const stepAt = (group: Group, at: number | null, row: ChatMessage): TurnSegment => {
    if (group.steps.length === 0) {
      group.steps.push({ until: Infinity, segment: { requestId: row.id, uuid: '', startTs: at ?? 0, apiMs: 0, cost: 0, tools: [], tokens: { ...NO_TOKENS } } });
    }
    return (at === null ? undefined : group.steps.find(({ until }) => at <= until)?.segment) ?? group.steps.at(-1)!.segment;
  };

  const waited = bankPermissionWaits(waits, () => undefined, emptyRollup());
  const calls = new Map<string, { row: ChatMessage; segment: TurnSegment }>();
  const agents = new Map<string, { run: StatsSubagentRun; segment: TurnSegment; began: number | null }>();
  const subagents: StatsSubagentRun[] = [];
  let last: number | null = null;
  for (const { row, group } of placed) {
    const at = timeOf(row);
    if (row.role === 'compaction') group.message.compactions++;
    if (row.role === 'assistant' || row.role === 'thinking' || row.role === 'tool_use') {
      const segment = stepAt(group, at, row);
      if (segment.uuid === '') {
        segment.uuid = row.id;
        if (at !== null) segment.startTs = at;
      }
      if (at !== null && last !== null) segment.apiMs += Math.max(0, at - last);
      if (row.role === 'tool_use' && row.toolUseId) {
        calls.set(row.toolUseId, { row, segment });
        const action = actionOf(row);
        if (action.kind === 'subagent') {
          const run = { useId: row.toolUseId, description: action.description ?? '', agentType: action.agentType ?? '', ms: 0, cost: 0 };
          subagents.push(run);
          if (action.agentId !== undefined) agents.set(action.agentId, { run, segment, began: at });
        }
      }
    } else if (row.role === 'tool_result') {
      const call = row.toolUseId === undefined ? undefined : calls.get(row.toolUseId);
      if (call) closeCall(call, row, waited.get(row.toolUseId!) ?? 0);
    }
    if (at !== null && WORK.has(row.role)) last = Math.max(last ?? at, at);
  }

  let offMessageCost = 0;
  /** The turn the session's last answer was of is no longer in the conversation. */
  let takenBack = false;
  const runs = new Map<string, Map<string | null, { first: number; last: number }>>();
  for (const response of responses ?? []) {
    const { by, turn, agent, cost } = response;
    const at = responseTime(response);
    if (by === 'session') {
      takenBack = turns !== null && turn !== null && !turns.has(turn);
      if (takenBack) offMessageCost += cost?.usd ?? 0;
      continue;
    }
    const started = agent === undefined ? undefined : agents.get(agent);
    if (started) {
      started.run.cost += cost?.usd ?? 0;
      started.segment.cost += cost?.usd ?? 0;
      const turnsOf = runs.get(agent!) ?? new Map<string | null, { first: number; last: number }>();
      runs.set(agent!, turnsOf);
      // Its first turn began with the call; of a later one only its answers tell.
      const first = turnsOf.size === 0 ? started.began ?? at : at;
      turnsOf.set(turn, { first: turnsOf.get(turn)?.first ?? first, last: at });
      continue;
    }
    // One an agent started, or the provider's own: with the message that was worked on then.
    const group = takenBack ? undefined : groupAt(at);
    const target = group && (lastOf(group.steps, ({ segment }) => segment.startTs <= at)?.segment ?? group.steps[0]?.segment ?? group.message);
    if (target) target.cost += cost?.usd ?? 0;
    else offMessageCost += cost?.usd ?? 0;
  }
  for (const [agent, turnsOf] of runs) {
    agents.get(agent)!.run.ms = [...turnsOf.values()].reduce((sum, { first, last: end }) => sum + Math.max(0, end - first || 0), 0);
  }

  return {
    messages: groups.map(({ message, steps }) => summed(message, steps.map(({ segment }) => segment))),
    subagents, offMessageCost, unmatchedSubagentCost: 0,
  };
}

function closeCall({ row, segment }: { row: ChatMessage; segment: TurnSegment }, result: ChatMessage, waitMs: number): void {
  const { name, kind } = countedAs(row);
  const { ms } = runMsOf(row, result, waitMs);
  const label = actionLabel(actionOf(row), row.toolInput);
  segment.tools.push({
    name, kind, ms, isError: result.isError === true, resultChars: result.text?.length ?? 0, useId: row.toolUseId!,
    ...(label ? { label } : {}), ...(waitMs > 0 ? { waitMs } : {}),
  });
}

function summed(message: StatsMessage, turns: TurnSegment[]): StatsMessage {
  const sum = { ...message, turns };
  for (const { apiMs, cost, tokens, tools } of turns) {
    sum.apiMs += apiMs;
    sum.cost += cost;
    for (const { kind, ms } of tools) {
      if (kind === 'local') sum.localToolMs += ms;
      else if (kind === 'mcp') sum.mcpMs += ms;
      else if (kind === 'subagent') sum.subagentMs += ms;
    }
    const context = tokens.input + tokens.cacheRead + tokens.cacheCreation;
    if (context > 0) sum.contextTokens = context;
  }
  return sum;
}
