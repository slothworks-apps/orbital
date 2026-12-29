import { isDeepStrictEqual } from 'node:util';
import type { QueryFn } from '../../src/runner/runner.js';
import { OutputLog, serialise } from './output.js';
import {
  CONTROL_METHODS, errorText, isFromOrbital, plain, sessionIdOf, shownOptions,
  type CallbackRef, type Entry, type FromOrbital, type ShownOptions,
} from './recording.js';
import { play, tick, type Place, type Scenario, type Sdk, type Wait } from './stage.js';

/**
 * Plays a recording back in the SDK's place (spec
 * 2026-12-29-more-than-one-ai-provider-design § Step 1, Replay).
 *
 * One cursor goes through the entries of all files. What came from the SDK it
 * hands over; at what came from Orbital it holds until Orbital has done it.
 * Between two entries it lets everything settle, so the order of the output
 * depends on the recording and not on how many promises the code under test
 * goes through. Nothing here waits by time: when Orbital, the scenario and
 * the recording have all stopped moving, that is a failure, and it says what
 * each of them waits for.
 */

/** The clock the code under test runs on, set by the recorded times. */
export interface Clock {
  advanceTo(t: number): Promise<void>;
}

/** Something Orbital did, waiting to be matched with the entry the recording has for it. */
type Arrival = { query: number } & (
  | { kind: 'start'; sessionId: string }
  | { kind: 'sent'; message: Record<string, any> }
  | { kind: 'inputEnd' }
  | { kind: 'call'; method: string; args: unknown[]; resolve: (v: unknown) => void; reject: (e: Error) => void }
  | { kind: 'reply'; id: number; result?: unknown; error?: string }
);

/** The replayed half of one query. */
interface LiveQuery {
  options: Record<string, any>;
  /** Handed over by the recording, not read by Orbital yet. */
  unread: Array<{ message: Record<string, any> } | { end: true } | { throw: string }>;
  wake: () => void;
  ended: boolean;
  calls: Map<number, Extract<Arrival, { kind: 'call' }>>;
  callbacks: Map<number, { name: string; controller: AbortController }>;
}

type Waiting =
  | { kind: 'ready'; what: string; go: () => void }
  | { kind: 'until'; wait: Wait<unknown>; go: (value: unknown) => void };

const short = (value: unknown) => JSON.stringify(value)?.slice(0, 200);

function callbackName(ref: CallbackRef, args: unknown[]): string {
  if (ref === 'canUseTool') return `canUseTool ${String(args[0])}`;
  return `${ref.event} hook ${ref.matcher}.${ref.hook}`;
}

/** What the CLI went on by: the verdict, without its wording. */
function verdictOf(result: unknown): unknown {
  const r = (result ?? {}) as { behavior?: unknown; hookSpecificOutput?: { permissionDecision?: unknown } };
  return r.behavior ?? r.hookSpecificOutput?.permissionDecision ?? null;
}

export class Replay implements Sdk {
  /** Orbital's own random uuids, and what the recording calls them. */
  readonly recordedIds = new Map<string, string>();
  private entries: Array<{ query: number; line: number; entry: Entry }>;
  private cursor = 0;
  private queries: LiveQuery[] = [];
  private arrivals: Arrival[] = [];
  private freshIds: string[];
  private waiting: Waiting | null = null;
  private doing = 'has not begun';
  private finished = false;
  /** Grows with everything that happens; standing still over a tick is what "settled" means. */
  private activity = 0;

  constructor(files: Entry[][], private clock: Clock, private log: OutputLog) {
    this.entries = files
      .flatMap((entries, query) => entries.map((entry, i) => ({ query, line: i + 1, entry })))
      .sort((a, b) => a.entry.n - b.entry.n);
    this.freshIds = this.entries.flatMap(({ entry }) =>
      entry.kind === 'start' && (!entry.options.resume || entry.options.forkSession) ? [entry.sessionId] : []);
    log.onChange(() => { this.activity += 1; });
  }

  newSessionId(): string {
    const id = this.freshIds.shift();
    if (!id) throw this.failure('Orbital starts a new session the recording does not have');
    return id;
  }

  started(): number {
    return this.queries.length;
  }

  ended(index: number): boolean {
    return this.queries[index]?.ended === true;
  }

  ready(what: string): Promise<void> {
    this.doing = `wants to ${what}`;
    return new Promise((resolve) => {
      this.wait({ kind: 'ready', what, go: () => {
        this.doing = `is in the middle of: ${what}`;
        resolve();
      } });
    });
  }

  until<T>(wait: Wait<T>): Promise<T> {
    this.doing = `waits for ${wait.what}`;
    return new Promise((resolve) => {
      this.wait({ kind: 'until', wait, go: (value) => resolve(value as T) });
    });
  }

  /** The scenario has nothing more to do. */
  finish(): void {
    this.finished = true;
    this.doing = 'has finished';
    this.activity += 1;
  }

  queryFn: QueryFn = ({ prompt, options }) => {
    this.log.push({ start: shownOptions(options) });
    const query = this.queries.length;
    const live: LiveQuery = {
      options, unread: [], wake: () => {}, ended: false, calls: new Map(), callbacks: new Map(),
    };
    this.queries.push(live);
    this.arrive({ query, kind: 'start', sessionId: sessionIdOf(options) });
    void (async () => {
      for await (const message of prompt) this.arrive({ query, kind: 'sent', message: plain(message) as Record<string, any> });
      this.arrive({ query, kind: 'inputEnd' });
    })();
    const controls = Object.fromEntries(CONTROL_METHODS.map((method) => [
      method,
      (...args: unknown[]) => new Promise<unknown>((resolve, reject) => {
        this.arrive({ query, kind: 'call', method, args: plain(args), resolve, reject });
      }),
    ]));
    return Object.assign(this.read(live), controls) as ReturnType<QueryFn>;
  };

  /** Goes through the whole recording. Rejects at the first thing that is not as recorded. */
  async run(): Promise<void> {
    await this.settle();
    while (this.cursor < this.entries.length) {
      const { query, entry } = this.entries[this.cursor];
      // Also ahead of what Orbital did: it did it at this time, and the timers
      // due before it had fired.
      await this.clock.advanceTo(entry.t);
      await this.settle();
      if (isFromOrbital(entry)) this.accept(entry, await this.hold(entry));
      else this.deliver(this.queries[query], entry);
      this.cursor += 1;
      await this.settle();
    }
    if (this.arrivals.length > 0) throw this.failure(`The recording is over, and Orbital did more: ${this.did(this.arrivals[0])}`);
    if (!this.finished) throw this.failure('The recording is over, and the scenario is not');
    this.queries.forEach((q, i) => {
      if (q.unread.length > 0) throw this.failure(`Orbital stopped reading query ${i + 1} before ${short(q.unread[0])}`);
    });
  }

  private wait(waiting: Waiting): void {
    if (this.waiting) throw new Error('a scenario does one thing at a time: await each step');
    this.waiting = waiting;
    this.activity += 1;
  }

  private release(): void {
    const { waiting } = this;
    if (waiting?.kind === 'until') {
      const found = waiting.wait.find();
      if (!found) return;
      this.waiting = null;
      this.activity += 1;
      found.take();
      waiting.go(found.value);
    }
  }

  private async settle(): Promise<void> {
    let before: number;
    do {
      before = this.activity;
      await tick();
      this.release();
    } while (this.activity !== before);
  }

  private arrive(arrival: Arrival): void {
    this.arrivals.push(arrival);
    this.activity += 1;
  }

  /** The next thing Orbital does, letting the scenario act when nothing comes by itself. */
  private async hold(entry: FromOrbital): Promise<Arrival> {
    for (;;) {
      const arrival = this.arrivals.shift();
      if (arrival) return arrival;
      if (this.waiting?.kind !== 'ready') throw this.failure(`Orbital never did what the recording has next: ${this.has(entry)}`);
      const { go } = this.waiting;
      this.waiting = null;
      go();
      await this.settle();
    }
  }

  private accept(entry: FromOrbital, arrival: Arrival): void {
    const { query } = this.entries[this.cursor];
    const wrong = () => this.failure(
      `Orbital did something else than the recording has.\n  recorded: ${this.has(entry)}\n  now: ${this.did(arrival)}`,
    );
    if (arrival.query !== query) throw wrong();
    if (entry.kind === 'start' && arrival.kind === 'start') {
      if (arrival.sessionId !== entry.sessionId) throw wrong();
    } else if (entry.kind === 'sent' && arrival.kind === 'sent') {
      const { uuid: recorded, ...then } = entry.message;
      const { uuid: minted, ...now } = arrival.message;
      if (!isDeepStrictEqual(then, now) || (recorded === undefined) !== (minted === undefined)) throw wrong();
      if (recorded) this.recordedIds.set(String(minted), String(recorded));
    } else if (entry.kind === 'call' && arrival.kind === 'call') {
      if (entry.method !== arrival.method || !isDeepStrictEqual(entry.args, this.asRecorded(arrival.args))) throw wrong();
      this.queries[query].calls.set(entry.id, arrival);
    } else if (entry.kind === 'reply' && arrival.kind === 'reply') {
      // Only the verdict: other words for the same answer are a change to the
      // expected output, where they are logged, not a reason to record again.
      if (entry.id !== arrival.id || !isDeepStrictEqual(verdictOf(entry.result), verdictOf(arrival.result))) throw wrong();
      if ((entry.error === undefined) !== (arrival.error === undefined)) throw wrong();
    } else if (entry.kind !== arrival.kind) throw wrong();
  }

  private deliver(query: LiveQuery, entry: Entry): void {
    switch (entry.kind) {
      case 'message':
        query.unread.push({ message: this.asMinted(entry.message) });
        query.wake();
        return;
      case 'end':
        query.unread.push({ end: true });
        query.wake();
        return;
      case 'throw':
        query.unread.push({ throw: entry.error });
        query.wake();
        return;
      case 'answer': {
        const call = query.calls.get(entry.id);
        if (entry.error !== undefined) call?.reject(new Error(entry.error));
        else call?.resolve(plain(entry.result));
        return;
      }
      case 'abort':
        query.callbacks.get(entry.id)?.controller.abort();
        return;
      case 'callback':
        this.callBack(query, entry);
    }
  }

  /** Really calls the callback Orbital gave the query. */
  private callBack(query: LiveQuery, entry: Extract<Entry, { kind: 'callback' }>): void {
    const { callback, id } = entry;
    const name = callbackName(callback, entry.args);
    const fn = callback === 'canUseTool'
      ? query.options.canUseTool
      : query.options.hooks?.[callback.event]?.[callback.matcher]?.hooks?.[callback.hook];
    if (typeof fn !== 'function') throw this.failure(`The recording calls ${name}, which Orbital no longer gives the SDK`);
    const controller = new AbortController();
    query.callbacks.set(id, { name, controller });
    const [first, second, options] = this.asMinted(entry.args) as [unknown, unknown, object | undefined];
    const index = this.queries.indexOf(query);
    Promise.resolve()
      // JSON has no undefined, which is what a hook outside a tool call gets.
      .then(() => fn(first, second ?? undefined, { ...options, signal: controller.signal }) as unknown)
      .then(
        (result) => {
          this.log.push({ reply: name, result });
          this.arrive({ query: index, kind: 'reply', id, result: plain(result) });
        },
        (err) => this.arrive({ query: index, kind: 'reply', id, error: errorText(err) }),
      );
  }

  /** The stream Orbital reads. */
  private async *read(live: LiveQuery): AsyncGenerator<any> {
    try {
      for (;;) {
        const next = live.unread.shift();
        if (!next) {
          await new Promise<void>((resolve) => { live.wake = resolve; });
          continue;
        }
        if ('end' in next) return;
        if ('throw' in next) throw new Error(next.throw);
        yield next.message;
      }
    } finally {
      live.ended = true;
      this.activity += 1;
    }
  }

  /** A recorded value with the uuids Orbital minted this time in place of the recorded ones, as the CLI would echo them. */
  private asMinted<T>(value: T): T {
    let text = JSON.stringify(value);
    for (const [minted, recorded] of this.recordedIds) text = text.replaceAll(recorded, minted);
    return JSON.parse(text) as T;
  }

  private asRecorded<T>(value: T): T {
    let text = JSON.stringify(value);
    for (const [minted, recorded] of this.recordedIds) text = text.replaceAll(minted, recorded);
    return JSON.parse(text) as T;
  }

  private has(entry: FromOrbital): string {
    const { query } = this.entries[this.cursor];
    if (entry.kind === 'reply') {
      const callback = this.queries[query]?.callbacks.get(entry.id)?.name;
      return `the answer to ${callback}, ${short(entry.result ?? entry.error)}`;
    }
    if (entry.kind === 'start') return `the start of session ${entry.sessionId}`;
    return this.did({ ...entry, query } as Arrival);
  }

  private did(arrival: Arrival): string {
    const where = ` (query ${arrival.query + 1})`;
    switch (arrival.kind) {
      case 'start': return `the start of session ${arrival.sessionId}${where}`;
      case 'sent': return `the message ${short(arrival.message.message)}${where}`;
      case 'inputEnd': return `the end of its input${where}`;
      case 'call': return `the control call ${arrival.method}(${arrival.args.map(short).join(', ')})${where}`;
      case 'reply': return `the answer to ${this.queries[arrival.query].callbacks.get(arrival.id)?.name}, ${short(arrival.result ?? arrival.error)}${where}`;
    }
  }

  private failure(message: string): Error {
    const at = this.entries[this.cursor];
    const where = at ? `at ${at.query + 1}.jsonl:${at.line}` : 'after the last entry';
    return new Error(`${message}\n  ${where}; the scenario ${this.doing}\n${this.log.tail()}`);
  }
}

/** Where a replayed session runs: the names the cleaner puts in place of the real ones. */
export const REPLAY_CWD = '/work/project';

export interface Replayed {
  /** The expected-output form of everything that came out. */
  text: string;
  options: ShownOptions[];
}

/** Replays `files` through today's Runner. `configDir` is an empty folder. */
export async function replay(scenario: Scenario, files: Entry[][], clock: Clock, configDir: string): Promise<Replayed> {
  const log = new OutputLog();
  const sdk = new Replay(files, clock, log);
  const place: Place = { cwd: REPLAY_CWD, configDir, env: {} };
  await Promise.all([sdk.run(), play(scenario, sdk, log, place).then(() => sdk.finish())]);
  return { text: serialise(log, sdk.recordedIds), options: log.entries.flatMap((e) => ('start' in e ? [e.start] : [])) };
}
