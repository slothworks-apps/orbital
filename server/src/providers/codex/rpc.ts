import { StringDecoder } from 'node:string_decoder';
import { record } from './protocol.js';

/** Codex refused a request, in its own words. */
export class RpcError extends Error {
  constructor(message: string, readonly code: number | null) {
    super(message);
  }
}

/** The other end is gone, so nothing will answer. */
export class DisconnectedError extends Error {}

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export interface RpcHandlers {
  notification(method: string, params: unknown): void;
  /**
   * A request of the other end's. The answer may take as long as a person
   * does; null refuses the request, so that nobody waits for one that will
   * never come.
   */
  request(method: string, params: unknown, id: string | number): Promise<unknown> | null;
  /**
   * Orbital could not deal with a message. What was in it is lost, so nothing
   * goes on from here: `connect` ends the process.
   */
  failed?(error: Error): void;
}

/**
 * JSON-RPC as `codex app-server` speaks it over stdio: a message per line,
 * without the `jsonrpc` field. Lines go in through `line` and out through
 * `write`, so a recording can stand in for the process.
 */
export class RpcClient {
  private lastId = 0;
  private waiting = new Map<number, { resolve: (result: unknown) => void; reject: (error: Error) => void }>();
  private gone: DisconnectedError | null = null;

  constructor(private readonly write: (line: string) => void, private readonly handlers: RpcHandlers) {}

  call(method: string, params: unknown): Promise<unknown> {
    if (this.gone) return Promise.reject(this.gone);
    const id = ++this.lastId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ id, method, params });
    });
  }

  notify(method: string): void {
    if (!this.gone) this.send({ method });
  }

  /** Every call still waiting fails, and nothing is written any more. */
  disconnect(reason: string): void {
    if (this.gone) return;
    this.gone = new DisconnectedError(reason);
    for (const { reject } of this.waiting.values()) reject(this.gone);
    this.waiting.clear();
  }

  line(line: string): void {
    if (this.gone || line.trim() === '') return;
    let message;
    try {
      message = record(JSON.parse(line));
    } catch {
      message = null;
    }
    // Something else wrote to stdout. It is not for us, and says nothing about the next line.
    if (!message) return;
    const { id, method, params } = message;
    const named = typeof id === 'number' || typeof id === 'string';
    if (typeof method === 'string') {
      try {
        if (named) this.answer(id, method, params);
        else this.handlers.notification(method, params);
      } catch (error) {
        // Thrown on, it would be nobody's and end the server with every session in it.
        const why = error instanceof Error ? error : new Error(String(error));
        this.handlers.failed?.(why);
        this.disconnect(why.message);
      }
      return;
    }
    const call = typeof id === 'number' ? this.waiting.get(id) : undefined;
    if (!call) return;
    this.waiting.delete(id as number);
    const error = record(message.error);
    if (error) {
      call.reject(new RpcError(
        typeof error.message === 'string' ? error.message : 'Codex refused the request.',
        typeof error.code === 'number' ? error.code : null,
      ));
    } else {
      call.resolve(message.result);
    }
  }

  private answer(id: string | number, method: string, params: unknown): void {
    const answer = this.handlers.request(method, params, id);
    if (!answer) {
      this.send({ id, error: { code: METHOD_NOT_FOUND, message: `Orbital does not answer ${method}` } });
      return;
    }
    answer.then(
      (result) => { if (!this.gone) this.send({ id, result }); },
      (error: unknown) => {
        if (!this.gone) this.send({ id, error: { code: INTERNAL_ERROR, message: error instanceof Error ? error.message : String(error) } });
      },
    );
  }

  private send(message: object): void {
    this.write(JSON.stringify(message));
  }
}

/**
 * Cuts a stream into lines at `\n` alone. Not `node:readline`, which also cuts
 * at U+2028 and U+2029: those are legal inside a JSON string, and an answer
 * with one in it would arrive as two broken halves.
 */
export function lineSplitter(onLine: (line: string) => void): (chunk: Buffer) => void {
  const decoder = new StringDecoder('utf8');
  // In pieces, joined once a line is whole: one line can hold an image.
  let held: string[] = [];
  return (chunk) => {
    const parts = decoder.write(chunk).split('\n');
    for (const part of parts.slice(0, -1)) {
      onLine([...held, part].join(''));
      held = [];
    }
    held.push(parts[parts.length - 1]);
  };
}
