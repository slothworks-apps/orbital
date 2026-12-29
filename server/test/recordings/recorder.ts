import { randomUUID } from 'node:crypto';
import type { QueryFn } from '../../src/runner/runner.js';
import type { OutputLog } from './output.js';
import {
  CONTROL_METHODS, errorText, plain, sessionIdOf, shownOptions,
  type CallbackRef, type Entry, type FromOrbital, type FromSdk,
} from './recording.js';
import type { Sdk, Wait } from './stage.js';

/**
 * Stands between Orbital and a real `query()` and writes down everything that
 * passes, changing nothing (spec 2026-12-29-more-than-one-ai-provider-design
 * § Step 1, Recorder).
 */
export class Recorder implements Sdk {
  readonly files: Entry[][] = [];
  private n = 0;
  private readonly began = Date.now();
  private endedQueries = new Set<number>();

  /** `giveUpAfterMs`: a scenario waits for a state, never for a time; this only turns a wait that hangs into an error. */
  constructor(private realQuery: QueryFn, private log: OutputLog, private giveUpAfterMs: number) {}

  newSessionId(): string {
    return randomUUID();
  }

  ready(): Promise<void> {
    return Promise.resolve();
  }

  started(): number {
    return this.files.length;
  }

  ended(index: number): boolean {
    return this.endedQueries.has(index);
  }

  until<T>(wait: Wait<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      let scheduled = false;
      // On the next tick, not inside the change: the Runner is in the middle
      // of the very step that made it.
      const look = () => {
        if (scheduled) return;
        scheduled = true;
        setImmediate(() => {
          scheduled = false;
          const found = wait.find();
          if (!found) return;
          stop();
          found.take();
          resolve(found.value);
        });
      };
      const unsubscribe = this.log.onChange(look);
      const timer = setTimeout(() => {
        stop();
        reject(new Error(`gave up waiting for ${wait.what}\n${this.log.tail()}`));
      }, this.giveUpAfterMs);
      const stop = () => {
        clearTimeout(timer);
        unsubscribe();
      };
      look();
    });
  }

  queryFn: QueryFn = ({ prompt, options }) => {
    const query = this.files.length;
    const file: Entry[] = [];
    this.files.push(file);
    const write = (entry: FromSdk | FromOrbital) => {
      file.push({ n: ++this.n, t: Date.now() - this.began, ...plain(entry) });
    };
    let ids = 0;

    write({ kind: 'start', sessionId: sessionIdOf(options), options: shownOptions(options) });
    this.log.push({ start: shownOptions(options) });

    async function* input() {
      for await (const message of prompt) {
        write({ kind: 'sent', message: message as Record<string, any> });
        yield message;
      }
      write({ kind: 'inputEnd' });
    }

    const watched = (callback: CallbackRef, fn: (...args: any[]) => Promise<unknown>) =>
      async (first: unknown, second: unknown, opts: { signal: AbortSignal }) => {
        const id = ++ids;
        const { signal, ...rest } = opts;
        write({ kind: 'callback', id, callback, args: [first, second, rest] });
        const onAbort = () => write({ kind: 'abort', id });
        signal.addEventListener('abort', onAbort, { once: true });
        try {
          const result = await fn(first, second, opts);
          write({ kind: 'reply', id, result });
          return result;
        } catch (err) {
          write({ kind: 'reply', id, error: errorText(err) });
          throw err;
        } finally {
          signal.removeEventListener('abort', onAbort);
        }
      };
    const hooks = Object.fromEntries(
      Object.entries((options.hooks ?? {}) as Record<string, Array<{ hooks: any[] }>>).map(([event, matchers]) => [
        event,
        matchers.map((m, matcher) => ({ ...m, hooks: m.hooks.map((fn, hook) => watched({ event, matcher, hook }, fn)) })),
      ]),
    );

    const real = this.realQuery({
      prompt: input(),
      options: { ...options, hooks, canUseTool: watched('canUseTool', options.canUseTool as () => Promise<unknown>) },
    });

    const ended = () => {
      this.endedQueries.add(query);
      this.log.changed();
    };
    async function* output() {
      try {
        for await (const message of real) {
          write({ kind: 'message', message });
          yield message;
        }
        write({ kind: 'end' });
      } catch (err) {
        write({ kind: 'throw', error: errorText(err) });
        throw err;
      } finally {
        ended();
      }
    }

    const controls: Record<string, unknown> = {};
    for (const method of CONTROL_METHODS) {
      const fn = (real as Record<string, any>)[method];
      if (typeof fn !== 'function') continue;
      controls[method] = async (...args: unknown[]) => {
        const id = ++ids;
        write({ kind: 'call', id, method, args });
        try {
          const result: unknown = await fn.apply(real, args);
          write({ kind: 'answer', id, result });
          return result;
        } catch (err) {
          write({ kind: 'answer', id, error: errorText(err) });
          throw err;
        }
      };
    }
    return Object.assign(output(), controls) as ReturnType<QueryFn>;
  };
}
