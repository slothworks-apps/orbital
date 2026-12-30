import type { ImageWriter } from '../../images/store.js';
import type { ChatMessage } from '../../types.js';
import type { HistoryPage, RewindPlace } from '../types.js';
import { failureRow, rowsOf, saidBy, uuidOf } from './items.js';
import { lastPlanOf, planResultRow, startsWithApproval, type PlanFate } from './plan.js';
import { connect, greet, letGo, type AppServer, type StartAppServer } from './process.js';
import { turnsPage, type Turn } from './protocol.js';
import { RpcError, type RpcClient } from './rpc.js';

/** What a page is asked for with (`DriverHistory.page`). */
export interface PageRequest {
  before?: string;
  turns: number;
  /** Only what comes before this place (`RewindPlace.at`). */
  until?: string;
}

/**
 * What Codex says of a thread it has nothing written about: one that never
 * ran a turn, or one it deleted. The last is its word for one whose first turn
 * has only begun; it reads any other of the same kind.
 */
const NOT_THERE = /no rollout found|not found|not materialized|paginated_threads is not supported/i;

/** What the session's own process knows and Codex does not write down, or not yet. */
export interface LiveRows {
  /** Rows by the turn they belong to: calls that still run, questions and their answers. */
  rows: { turnId: string; rows: ChatMessage[] }[];
  /** What became of a plan, by its id, before a turn after it says so. */
  plans: ReadonlyMap<string, PlanFate>;
  /** The model of each turn it ran. */
  models: ReadonlyMap<string, string>;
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

/** One page of turns, newest first; null for a thread Codex has nothing of. */
async function turnsBefore(rpc: RpcClient, threadId: string, limit: number, cursor?: string) {
  let answer: unknown;
  try {
    answer = await rpc.call('thread/turns/list', {
      threadId, limit, sortDirection: 'desc', itemsView: 'full', ...(cursor !== undefined ? { cursor } : {}),
    });
  } catch (error) {
    if (error instanceof RpcError && NOT_THERE.test(error.message)) return null;
    throw error;
  }
  const page = turnsPage(answer);
  if (!page) throw new Error('Codex answered with no history');
  return page;
}

/**
 * The newest page before the turn `until`. Codex cannot be asked for one, so
 * the turns after it are gone through. A turn that is not there cuts nothing.
 */
async function turnsUntil(rpc: RpcClient, threadId: string, limit: number, until: string) {
  const newest = await turnsBefore(rpc, threadId, limit);
  for (let page = newest; page; page = page.next === null ? null : await turnsBefore(rpc, threadId, limit, page.next)) {
    const at = page.turns.findIndex(({ id }) => id === until);
    if (at < 0) continue;
    const { next } = page;
    const turns = page.turns.slice(at + 1);
    return turns.length > 0 || next === null ? { turns, next } : turnsBefore(rpc, threadId, limit, next);
  }
  return newest;
}

/** The message a turn began with, where a person wrote it; one written into a running turn begins none. */
function openingOf(turn: Turn) {
  const [first] = turn.items;
  return first?.type === 'userMessage' && !startsWithApproval(turn) ? first : null;
}

/** One page of a thread, asked of a Codex that is up. Its turns name no model, so `models` has them by turn. */
export async function historyPage(
  rpc: RpcClient, threadId: string, { before, turns, until }: PageRequest, models: ReadonlyMap<string, string>, images?: ImageWriter, live?: LiveRows,
): Promise<HistoryPage> {
  let approved = before?.startsWith(APPROVES) === true;
  const page = before === undefined && until !== undefined
    ? await turnsUntil(rpc, threadId, turns, until)
    : await turnsBefore(rpc, threadId, turns, approved ? before!.slice(APPROVES.length) : before);
  if (!page) return { rows: [], before: null, gone: true };
  const { next } = page;
  // Newest first, as Codex answers: each turn is read knowing the one after it.
  const rows = page.turns.map((turn, i, all) => {
    const opening = next !== null || i < all.length - 1 ? openingOf(turn) : null;
    const its = saidBy(models.get(turn.id) ?? live?.models.get(turn.id), rowsOfTurn(turn, approved, images, live))
      .map((row) => (opening && row.id === opening.id ? { ...row, rewindable: true as const } : row));
    approved = startsWithApproval(turn);
    return its;
  });
  return { rows: rows.reverse().flat(), turns: page.turns.map(({ id }) => id), before: next === null ? null : `${approved ? APPROVES : ''}${next}` };
}

const TURNS_LOOKED_THROUGH = 50;

/** Where the conversation is taken back to by the user message `uuid`; null for one no turn began with, and for the first. */
export async function rewindPlace(rpc: RpcClient, threadId: string, uuid: string): Promise<RewindPlace | null> {
  let newest = true;
  let cursor: string | undefined;
  do {
    const page = await turnsBefore(rpc, threadId, TURNS_LOOKED_THROUGH, cursor);
    if (!page) return null;
    for (const [i, turn] of page.turns.entries()) {
      const opening = openingOf(turn);
      if (opening && uuidOf(opening) === uuid) {
        const isFirst = page.next === null && i === page.turns.length - 1;
        return isFirst ? null : { at: turn.id, newest, text: opening.text };
      }
      newest = false;
    }
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return null;
}

/** How long the reader stays up after the last page it was asked for. */
export const READER_REST_MS = 60_000;

/** A Codex that answers, and its version where it says one. */
interface Greeted {
  rpc: RpcClient;
  version: string | null;
}

/**
 * The one process that reads the conversations nothing runs, for one Codex
 * directory. Started by the first question and ended after a rest: a list of
 * sessions is clicked through in bursts, and a start costs more than an
 * answer. It opens no thread and starts no turn, so it changes nothing.
 */
export class CodexReader {
  private running: { greeted: Promise<Greeted>; server: AppServer } | null = null;
  private asked = 0;
  private rest: NodeJS.Timeout | null = null;

  constructor(private readonly start: () => StartAppServer, private readonly restMs = READER_REST_MS) {}

  /** Runs one question, on a process that stays up at least until it is answered. */
  async ask<T>(question: (rpc: RpcClient, version: string | null) => Promise<T>): Promise<T> {
    this.asked += 1;
    if (this.rest) clearTimeout(this.rest);
    this.rest = null;
    try {
      const { rpc, version } = await this.up().greeted;
      return await question(rpc, version);
    } finally {
      this.asked -= 1;
      if (this.asked === 0) {
        this.rest = setTimeout(() => this.end(), this.restMs);
        this.rest.unref();
      }
    }
  }

  /** The next question goes to a new process, which knows what changed; the old one answers what it was asked. */
  renew(): void {
    if (this.asked === 0) this.end();
    else if (this.running) {
      const { server } = this.running;
      this.running = null;
      setTimeout(() => letGo(server), this.restMs).unref();
    }
  }

  end(): void {
    if (this.rest) clearTimeout(this.rest);
    this.rest = null;
    if (this.running) letGo(this.running.server);
    this.running = null;
  }

  private up() {
    if (this.running) return this.running;
    // Nothing here runs a turn, so nothing Codex asks could be meant for anyone.
    const { rpc, server } = connect(this.start(), { notification: () => {}, request: () => null });
    const running = { greeted: greet(rpc).then((version) => ({ rpc, version })), server };
    this.running = running;
    // Gone, or not good enough: the next question starts another.
    const forget = () => { if (this.running === running) this.running = null; };
    void server.exited.then(forget);
    running.greeted.catch(() => {
      forget();
      server.kill();
    });
    return running;
  }
}
