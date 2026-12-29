import type { ImageWriter } from '../../images/store.js';
import type { HistoryPage } from '../types.js';
import { failureRow, rowsOf } from './items.js';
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

function rowsOfTurn(turn: Turn, images?: ImageWriter) {
  const now = turn.startedAtMs !== null ? new Date(turn.startedAtMs).toISOString() : undefined;
  const rows = turn.items.flatMap((item) => {
    const { calls, outcome } = rowsOf(item, { images, now });
    return [...calls, ...outcome];
  });
  // Codex keeps a turn's times in whole seconds, so its start can be before
  // its own first message; the failure came after everything else.
  const failed = failureRow(turn, rows.at(-1)?.timestamp ?? now);
  return failed ? [...rows, failed] : rows;
}

/** One page of a thread, asked of a Codex that is up. */
export async function historyPage(rpc: RpcClient, threadId: string, { before, turns }: PageRequest, images?: ImageWriter): Promise<HistoryPage> {
  let answer: unknown;
  try {
    answer = await rpc.call('thread/turns/list', {
      threadId, limit: turns, sortDirection: 'desc', itemsView: 'full', ...(before !== undefined ? { cursor: before } : {}),
    });
  } catch (error) {
    if (error instanceof RpcError && NOT_THERE.test(error.message)) return { rows: [], before: null };
    throw error;
  }
  const page = turnsPage(answer);
  if (!page) throw new Error('Codex answered with no history');
  return { rows: page.turns.reverse().flatMap((turn) => rowsOfTurn(turn, images)), before: page.next };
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
