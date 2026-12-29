import { actionOf } from '@orbital/shared/toolActions';
import type { ResponseUsage } from '../providers/types.js';
import type { ChatMessage } from '../types.js';
import {
  bankPermissionWaits, emptyRollup, emptyToolStat, histogramBucket,
  type PermissionWait, type StatsRollup, type SubagentModelUsage, type ToolKind,
} from './compute.js';

/**
 * The stats of a session whose provider keeps the conversation: the time from
 * its rows, the tokens and the cost from what the driver says each answer took.
 */

/** What a session's answers cost, as its driver counted it. USD. */
export interface TakenCost {
  /** Of the session's own answers. */
  main: number;
  /** Of its subagents' and of the provider's own agents'. */
  subagents: number;
  /** How much of both is an estimate. */
  estimated: number;
  /** How many answers have a price, and how many none: what those cost is not known. */
  priced: number;
  unpriced: number;
}

/** Null where the provider did not write down what the answers took. */
export function takenCost(responses: readonly ResponseUsage[] | null): TakenCost | null {
  if (!responses) return null;
  const taken: TakenCost = { main: 0, subagents: 0, estimated: 0, priced: 0, unpriced: 0 };
  for (const { by, cost } of responses) {
    if (!cost) {
      taken.unpriced++;
      continue;
    }
    taken.priced++;
    taken[by === 'session' ? 'main' : 'subagents'] += cost.usd;
    if (cost.estimated) taken.estimated += cost.usd;
  }
  return taken;
}

/** The names the stats know a question and a plan approval by, whatever the provider's tool is called. */
const HUMAN_TOOLS = { question: 'AskUserQuestion', plan: 'ExitPlanMode' } as const;

/** How a call is counted: under which name, and as whose time. */
export function countedAs(call: ChatMessage): { name: string; kind: ToolKind } {
  const action = actionOf(call);
  const name = call.toolName ?? '';
  switch (action.kind) {
    case 'question':
    case 'plan':
      return { name: HUMAN_TOOLS[action.kind], kind: 'human' };
    case 'mcp':
      // An agent can name the server and the tool apart; the stats tell an MCP tool by its name.
      return { name: name.startsWith('mcp__') ? name : `mcp__${action.server}__${action.tool}`, kind: 'mcp' };
    case 'sessionMessage':
      return { name, kind: 'mcp' };
    case 'subagent':
      return { name, kind: 'subagent' };
    case 'other':
      return { name, kind: action.waitsFor === 'subagent' ? 'subagent' : 'local' };
    default:
      return { name, kind: 'local' };
  }
}

/** When a row was; null where it does not say. */
export const timeOf = ({ timestamp }: ChatMessage): number | null => {
  const at = timestamp === undefined ? Number.NaN : Date.parse(timestamp);
  return Number.isNaN(at) ? null : at;
};

/**
 * The rollup `computeStats` makes of a transcript, made of a conversation's
 * rows, oldest first, by the same rules: the model's time is what passed
 * before each thing it said or called, a call's is until its result, and
 * waiting for the user is neither.
 */
export function rollupOfRows(
  rows: readonly ChatMessage[], responses: readonly ResponseUsage[] | null, waits: PermissionWait[],
): StatsRollup {
  const rollup = emptyRollup();
  countTokens(rollup, responses ?? []);
  rollup.turns = responses ? responses.filter(({ by }) => by === 'session').length : rows.filter(({ role }) => role === 'user').length;

  const calls = new Map(rows.flatMap((row) => (row.role === 'tool_use' && row.toolUseId ? [[row.toolUseId, row] as const] : [])));
  const waited = bankPermissionWaits(waits, (id) => {
    const call = calls.get(id);
    return call && countedAs(call).name;
  }, rollup);

  /** When the last thing before was over: what the model's time is measured from. */
  let last: number | null = null;
  const reached = (at: number | null) => { if (at !== null) last = Math.max(last ?? at, at); };
  for (const row of rows) {
    const at = timeOf(row);
    if (row.role === 'user') {
      reached(at);
    } else if (row.role === 'assistant' || row.role === 'thinking' || row.role === 'tool_use') {
      if (at !== null && last !== null) rollup.apiMs += Math.max(0, at - last);
      reached(at);
    } else if (row.role === 'tool_result') {
      const call = row.toolUseId === undefined ? undefined : calls.get(row.toolUseId);
      if (call) closeCall(rollup, call, row, waited.get(call.toolUseId!) ?? 0);
      reached(at);
    }
  }
  return rollup;
}

/** How long a call ran, less the wait for the user; null where its ends are not known. */
export function runMsOf(call: ChatMessage, result: ChatMessage, waitMs: number): { ran: number | null; ms: number } {
  const [start, end] = [timeOf(call), timeOf(result)];
  const ran = start !== null && end !== null ? Math.max(0, end - start) : null;
  return { ran, ms: Math.max(0, (ran ?? 0) - waitMs) };
}

function closeCall(rollup: StatsRollup, call: ChatMessage, result: ChatMessage, waitMs: number): void {
  const { name, kind } = countedAs(call);
  const { ran, ms } = runMsOf(call, result, waitMs);
  const breakdown = kind === 'human' ? rollup.humanBreakdown : rollup.toolBreakdown;
  const stat = (breakdown[name] ??= emptyToolStat());
  stat.calls++;
  stat.ms += ms;
  stat.resultChars += result.text?.length ?? 0;
  if (result.isError) stat.errors++;
  if (ran !== null) stat.buckets[histogramBucket(ms)]++;
  if (kind === 'human') {
    rollup.humanWaitMs += ms;
    return;
  }
  rollup.toolCalls++;
  if (result.isError) rollup.toolErrors++;
  if (kind === 'subagent') rollup.subagentMs += ms;
  else if (kind === 'mcp') rollup.mcpMs += ms;
  else rollup.localToolMs += ms;
}

function countTokens(rollup: StatsRollup, responses: readonly ResponseUsage[]): void {
  for (const { by, model, tokens } of responses) {
    if (by === 'session') {
      rollup.inputTokens += tokens.input;
      rollup.outputTokens += tokens.output;
      rollup.cacheReadTokens += tokens.cachedInput;
      rollup.cacheCreationTokens += tokens.cacheWrite;
      rollup.thinkingTokens += tokens.reasoning;
      continue;
    }
    rollup.subagentTokens += tokens.input + tokens.output + tokens.cachedInput + tokens.cacheWrite;
    const usage: SubagentModelUsage = (rollup.subagentUsage[model] ??= {
      input: 0, output: 0, cacheRead: 0, cacheCreation: 0, cacheCreation5m: 0, cacheCreation1h: 0,
    });
    usage.input += tokens.input;
    usage.output += tokens.output;
    usage.cacheRead += tokens.cachedInput;
    usage.cacheCreation += tokens.cacheWrite;
  }
}
