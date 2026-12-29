import type { ImageWriter } from '../../images/store.js';
import type { ChatMessage } from '../../types.js';
import type { HistoryPage } from '../types.js';
import { failureRow, rowsOf } from './items.js';
import { lastPlanOf, planResultRow, startsWithApproval, type PlanFate } from './plan.js';
import { connect, greet, type AppServer, type StartAppServer } from './process.js';
import { turnsPage, type Turn } from './protocol.js';
import { RpcError, type RpcClient } from './rpc.js';

/** What a page is asked for with (`DriverHistory.page`). */
export interface PageRequest {
  before?: string;
  turns: number;
}

/** What Codex says of a thread it has nothing written about: one that never ran a turn, or one it deleted. */
const NOT_THERE = /no rollout found|not found|not materialized/i;

/** What the session's own process knows and Codex does not write down, or not yet. */
export interface LiveRows {
  /** Rows by the turn they belong to: calls that still run, questions and their answers. */
  rows: { turnId: string; rows: ChatMessage[] }[];
  /** What became of a plan, by its id, before a turn after it says so. */
  plans: ReadonlyMap<string, PlanFate>;
}

/** `rows` with those of `more` it does not have, each where its time puts it. */
function withLive(rows: ChatMessage[], more: ChatMessage[]): ChatMessage[] {
  const known = new Set(rows.map(({ id }) => id));
  const all = [...rows];
  for (const row of more) {
    if (known.has(row.id)) continue;
    const at = row.timestamp === undefined ? -1 : all.findIndex(({ timestamp }) => timestamp !== undefined && timestamp > row.timestamp!);
    all.splice(at < 0 ? all.length : at, 0, row);
  }
  return all;
}

/** `approved`: the turn after this one begins with the approval of its plan. */
function rowsOfTurn(turn: Turn, approved: boolean, images?: ImageWriter, live?: LiveRows) {
  const now = turn.startedAtMs !== null ? new Date(turn.startedAtMs).toISOString() : undefined;
  const lastPlan = lastPlanOf(turn);
  const over = turn.items.flatMap((item, i): ChatMessage[] => {
    // One that did not come to its end left no mark while it ran either.
    if (item.type === 'contextCompaction' && turn.status !== 'completed' && i === turn.items.length - 1) return [];
    const { calls, outcome } = rowsOf(item, { images, now });
    if (item.type === 'contextCompaction' && turn.items.length === 1) return outcome.map(askedFor);
    if (item.type !== 'plan') return [...calls, ...outcome];
    const fate = live?.plans.get(item.id) ?? (approved && item.id === lastPlan ? 'approved' : 'refused');
    return fate === 'open' ? calls : [...calls, planResultRow(item.id, fate, calls[0]?.timestamp)];
  });
  const rows = withLive(over, live?.rows.flatMap((some) => (some.turnId === turn.id ? some.rows : [])) ?? []);
  // Codex keeps a turn's times in whole seconds, so its start can be before
  // its own first message; the failure came after everything else.
  const failed = failureRow(turn, rows.at(-1)?.timestamp ?? now);
  return failed ? [...rows, failed] : rows;
}

/** A compaction that is the whole of its turn is one the user asked for. */
const askedFor = (row: ChatMessage): ChatMessage =>
  (row.compaction ? { ...row, compaction: { ...row.compaction, trigger: 'manual' } } : row);

/** Before Codex's cursor of a page, where the page after it begins with the approval of a plan this one may end with. */
const APPROVES = 'approves:';

/** One page of a thread, asked of a Codex that is up. */
export async function historyPage(
  rpc: RpcClient, threadId: string, { before, turns }: PageRequest, images?: ImageWriter, live?: LiveRows,
): Promise<HistoryPage> {
  let approved = before?.startsWith(APPROVES) === true;
  const cursor = approved ? before!.slice(APPROVES.length) : before;
  let answer: unknown;
  try {
    answer = await rpc.call('thread/turns/list', {
      threadId, limit: turns, sortDirection: 'desc', itemsView: 'full', ...(cursor !== undefined ? { cursor } : {}),
    });
  } catch (error) {
    if (error instanceof RpcError && NOT_THERE.test(error.message)) return { rows: [], before: null };
    throw error;
  }
  const page = turnsPage(answer);
  if (!page) throw new Error('Codex answered with no history');
  // Newest first, as Codex answers: each turn is read knowing the one after it.
  const rows = page.turns.map((turn) => {
    const its = rowsOfTurn(turn, approved, images, live);
    approved = startsWithApproval(turn);
    return its;
  });
  return { rows: rows.reverse().flat(), before: page.next === null ? null : `${approved ? APPROVES : ''}${page.next}` };
}

/** How long the reader stays up after the last page it was asked for. */
export const READER_REST_MS = 60_000;

/**
 * The one process that reads the conversations nothing runs, for one Codex
 * directory. Started by the first question and ended after a rest: a list of
 * sessions is clicked through in bursts, and a start costs more than an
 * answer. It opens no thread and starts no turn, so it changes nothing.
 */
export class CodexReader {
  private running: { rpc: Promise<RpcClient>; server: AppServer } | null = null;
  private asked = 0;
  private rest: NodeJS.Timeout | null = null;

  constructor(private readonly start: () => StartAppServer, private readonly restMs = READER_REST_MS) {}

  /** Runs one question, on a process that stays up at least until it is answered. */
  async ask<T>(question: (rpc: RpcClient) => Promise<T>): Promise<T> {
    this.asked += 1;
    if (this.rest) clearTimeout(this.rest);
    this.rest = null;
    try {
      return await question(await this.up().rpc);
    } finally {
      this.asked -= 1;
      if (this.asked === 0) {
        this.rest = setTimeout(() => this.end(), this.restMs);
        this.rest.unref();
      }
    }
  }

  end(): void {
    if (this.rest) clearTimeout(this.rest);
    this.rest = null;
    this.running?.server.end();
    this.running = null;
  }

  private up() {
    if (this.running) return this.running;
    // Nothing here runs a turn, so nothing Codex asks could be meant for anyone.
    const { rpc, server } = connect(this.start(), { notification: () => {}, request: () => null });
    const running = { rpc: greet(rpc).then(() => rpc), server };
    this.running = running;
    // Gone, or not good enough: the next question starts another.
    const forget = () => { if (this.running === running) this.running = null; };
    void server.exited.then(forget);
    running.rpc.catch(() => {
      forget();
      server.kill();
    });
    return running;
  }
}
