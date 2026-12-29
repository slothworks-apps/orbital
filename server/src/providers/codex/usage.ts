import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline, type Readable } from 'node:stream';
import { createZstdDecompress } from 'node:zlib';
import type { ResponseUsage } from '../types.js';
import { costOfRequest } from './prices.js';
import { record } from './protocol.js';
import { lineSplitter } from './rpc.js';

/**
 * What each answer of a model took, read from the files Codex writes its
 * threads to (adr codex-usage-is-read-from-its-thread-files): its app-server
 * tells of a running session alone, and of one that is over it says nothing.
 * Read live and later alike, so the two cannot differ.
 */

/** Codex writes one of these when an answer is whole, before it says the turn is over. */
const USAGE_RECORD = 'token_usage_record';
/** What a turn was started with, written before its first answer. */
const TURN_CONTEXT = 'turn_context';

/** `rollout-<when>-<thread>.jsonl`, with a part of its own after the thread for what came after a rewind; `.zst` once it is old. */
const THREAD_FILE = /^rollout-.*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f-]+)?\.jsonl(?:\.zst)?$/;
const COMPRESSED = '.zst';

/** The thread a file of Codex's sessions belongs to, by its name; null for any other file. */
export const threadOfFile = (name: string): string | null => THREAD_FILE.exec(name)?.[1] ?? null;

const DAY_MS = 24 * 60 * 60 * 1000;

/** More of a file's first line than any was seen to have. */
const FIRST_LINE_BYTES = 1024 * 1024;
const CHUNK_BYTES = 64 * 1024;

/** How many files are open at once, whoever asks. */
const OPEN_AT_ONCE = 16;

/** What was read is kept for this long after it was last asked for, and of so many files. */
const KEPT_MS = 30 * 60_000;
const KEPT_FILES = 500;

interface ThreadFile {
  path: string;
  thread: string;
}

/** Whose thread a file holds. */
interface Origin {
  parent: string | null;
  reviewer: boolean;
}

/** What was read of a file, and how far. */
interface Read {
  bytes: number;
  responses: ResponseUsage[];
  /** The model each turn was started on. */
  started: Map<string, string>;
  /** The file holds an answer, whether or not what it took is written there. */
  answered: boolean;
}

const names = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);

/** When a thread was started: the first digits of its id are the time. */
const startOf = (thread: string): number => parseInt(thread.replaceAll('-', '').slice(0, 12), 16);

/** Codex keeps the files by the day, in a folder each, and the archived ones in one together. */
async function filesSince(home: string, since: number): Promise<ThreadFile[]> {
  // By the clock of wherever the computer was.
  const first = new Date(since - DAY_MS).toISOString().slice(0, 10);
  const root = join(home, 'sessions');
  const archive = join(home, 'archived_sessions');
  const days = (await Promise.all((await names(root)).filter((year) => year >= first.slice(0, 4)).map(async (year) => {
    const months = (await names(join(root, year))).filter((month) => `${year}-${month}` >= first.slice(0, 7));
    return Promise.all(months.map(async (month) => (await names(join(root, year, month)))
      .filter((day) => `${year}-${month}-${day}` >= first).map((day) => join(root, year, month, day))));
  }))).flat(2);
  const found = await Promise.all([...days, archive].map(async (dir) => (await names(dir)).flatMap((name) => {
    const thread = threadOfFile(name);
    return thread !== null && startOf(thread) >= since ? [{ path: join(dir, name), thread }] : [];
  })));
  return found.flat();
}

/** The text of a file. Whatever goes wrong with it, reading it throws, as with one stream alone. */
function contentOf(path: string, end = Infinity): Readable {
  const plain = createReadStream(path, { end, highWaterMark: CHUNK_BYTES });
  return path.endsWith(COMPRESSED) ? pipeline(plain, createZstdDecompress(), () => {}) : plain;
}

/** Runs what it is given, no more than `most` at a time. */
function atMost(most: number) {
  let free = most;
  const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (free > 0) free -= 1;
    else await new Promise<void>((resolve) => { waiting.push(resolve); });
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free += 1;
    }
  };
}

async function firstLine(path: string): Promise<string> {
  const input = contentOf(path, FIRST_LINE_BYTES);
  let text = '';
  try {
    for await (const chunk of input) {
      text += String(chunk);
      const end = text.indexOf('\n');
      if (end >= 0) return text.slice(0, end);
      if (text.length > FIRST_LINE_BYTES) break;
    }
  } catch {
    // Being written, compressed or removed: nothing is known of it yet.
  } finally {
    input.destroy();
  }
  return '';
}

function originIn(line: string): Origin | null {
  let meta;
  try {
    meta = record(record(JSON.parse(line))?.payload);
  } catch {
    return null;
  }
  if (!meta) return null;
  const subagent = record(record(meta.source)?.subagent);
  const spawned = record(subagent?.thread_spawn);
  const parent = meta.parent_thread_id ?? spawned?.parent_thread_id;
  return { parent: typeof parent === 'string' ? parent : null, reviewer: subagent?.other === 'guardian' };
}

const count = (value: unknown): number => (typeof value === 'number' && value > 0 ? value : 0);

/** One line of a thread's file as what it says an answer took; null for every other line. */
export function responseIn(line: string, by: ResponseUsage['by']): ResponseUsage | null {
  if (!line.includes(USAGE_RECORD)) return null;
  let entry;
  try {
    entry = record(JSON.parse(line));
  } catch {
    return null;
  }
  const said = entry?.type === USAGE_RECORD ? record(entry.payload) : null;
  const usage = record(said?.usage);
  if (!said || !usage || typeof said.model !== 'string') return null;
  const cachedInput = count(usage.cached_input_tokens);
  const cacheWrite = count(usage.cache_write_input_tokens);
  const tokens = {
    // Codex's number of the input has the cached in it.
    input: Math.max(0, count(usage.input_tokens) - cachedInput - cacheWrite), cachedInput, cacheWrite,
    output: count(usage.output_tokens),
  };
  const usd = costOfRequest(said.model, tokens);
  return {
    id: `${String(said.thread_id)}:${String(said.response_id)}`, by, model: said.model,
    ...(by !== 'session' ? { agent: String(said.thread_id) } : {}),
    turn: typeof said.turn_id === 'string' ? said.turn_id : null,
    at: typeof entry?.timestamp === 'string' ? entry.timestamp : null,
    tokens: { ...tokens, reasoning: count(usage.reasoning_output_tokens) },
    cost: usd === null ? null : { usd, estimated: true },
  };
}

/** A line that opens a turn, as the turn and the model it was started on; null for every other line. */
function openingIn(line: string): { turn: string; model: string } | null {
  if (!line.includes(TURN_CONTEXT)) return null;
  let entry;
  try {
    entry = record(JSON.parse(line));
  } catch {
    return null;
  }
  const said = entry?.type === TURN_CONTEXT ? record(entry.payload) : null;
  return typeof said?.turn_id === 'string' && typeof said.model === 'string' ? { turn: said.turn_id, model: said.model } : null;
}

/** Of answers oldest first. */
export const modelsByTurn = (responses: readonly ResponseUsage[]): ReadonlyMap<string, string> =>
  new Map(responses.flatMap(({ turn, model }) => (turn === null ? [] : [[turn, model] as const])));

/** What the sessions of a Codex directory took. */
export interface UsageSource {
  /**
   * Every answer of the thread, of its subagents and of the reviewers of
   * both, oldest first. Null when there were answers and what they took is
   * not written down, as before Codex kept it, and for a thread with no file.
   */
  of(home: string, thread: string): Promise<ResponseUsage[] | null>;
  /** The model each turn of the thread was last answered by, or was started on where no answer of it is written down. */
  modelsOf(home: string, thread: string): Promise<ReadonlyMap<string, string>>;
}

export class UsageFiles implements UsageSource {
  private readonly origins = new Map<string, Origin>();
  /** The one asked for last is the last. */
  private readonly read = new Map<string, Read>();
  private readonly limited = atMost(OPEN_AT_ONCE);
  private rest: NodeJS.Timeout | null = null;

  async of(home: string, thread: string): Promise<ResponseUsage[] | null> {
    this.inUse();
    const since = startOf(thread);
    const files = await filesSince(home, Number.isNaN(since) ? 0 : since);
    if (!files.some((file) => file.thread === thread)) return null;
    const origins = new Map(await Promise.all(files.map(async (file) => [file, await this.originOf(file)] as const)));
    // Whoever a thread of the session started belongs to it, however deep.
    const ofIt = new Set([thread]);
    for (let before = 0; before !== ofIt.size;) {
      before = ofIt.size;
      for (const [file, origin] of origins) if (origin && origin.parent !== null && ofIt.has(origin.parent)) ofIt.add(file.thread);
    }
    const read = await Promise.all(files.filter((file) => ofIt.has(file.thread)).map((file) => {
      const by = file.thread === thread ? 'session' : origins.get(file)?.reviewer ? 'reviewer' : 'subagent';
      return this.readFile(file.path, by);
    }));
    const responses = read.flatMap((it) => it.responses).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
    return responses.length === 0 && read.some(({ answered }) => answered) ? null : responses;
  }

  async modelsOf(home: string, thread: string): Promise<ReadonlyMap<string, string>> {
    this.inUse();
    const since = startOf(thread);
    const files = (await filesSince(home, Number.isNaN(since) ? 0 : since)).filter((file) => file.thread === thread);
    const read = await Promise.all(files.map(({ path }) => this.readFile(path, 'session')));
    return new Map([...read.flatMap(({ started }) => [...started]), ...modelsByTurn(read.flatMap(({ responses }) => responses))]);
  }

  /** Nothing is kept once nobody has asked for a while, as when Codex was switched off. */
  private inUse(): void {
    if (this.rest) clearTimeout(this.rest);
    this.rest = setTimeout(() => {
      this.rest = null;
      this.read.clear();
      this.origins.clear();
    }, KEPT_MS);
    this.rest.unref();
  }

  private keep(path: string, read: Read): Read {
    this.read.delete(path);
    this.read.set(path, read);
    for (const oldest of this.read.keys()) {
      if (this.read.size <= KEPT_FILES) break;
      this.read.delete(oldest);
    }
    return read;
  }

  private async originOf({ path, thread }: ThreadFile): Promise<Origin | null> {
    const known = this.origins.get(thread);
    if (known) return known;
    const origin = originIn(await this.limited(() => firstLine(path)));
    if (origin) this.origins.set(thread, origin);
    return origin;
  }

  /** Only what was added since the last time: a session's file grows with every turn, pictures and all. */
  private readFile(path: string, by: ResponseUsage['by']): Promise<Read> {
    return this.limited(() => this.readOn(path, by));
  }

  private async readOn(path: string, by: ResponseUsage['by']): Promise<Read> {
    const compressed = path.endsWith(COMPRESSED);
    const size = (await stat(path).catch(() => null))?.size ?? 0;
    const known = this.read.get(path) ?? { bytes: 0, responses: [], started: new Map(), answered: false };
    if (size <= known.bytes) return known.bytes > 0 ? this.keep(path, known) : known;
    const next: Read = { bytes: known.bytes, responses: [...known.responses], started: new Map(known.started), answered: known.answered };
    const split = lineSplitter((line) => {
      const response = responseIn(line, by);
      const opening = response ? null : openingIn(line);
      if (response) next.responses.push(response);
      else if (opening) next.started.set(opening.turn, opening.model);
      else if (!next.answered && line.includes('"role":"assistant"')) next.answered = true;
    });
    try {
      if (compressed) {
        for await (const chunk of contentOf(path)) split(chunk as Buffer);
        next.bytes = size;
      } else {
        // Up to the last whole line: the rest is still being written.
        const file = await open(path, 'r');
        try {
          let whole = known.bytes;
          let at = known.bytes;
          for await (const chunk of file.createReadStream({ start: known.bytes, end: size - 1, autoClose: false })) {
            const bytes = chunk as Buffer;
            const end = bytes.lastIndexOf(0x0a);
            if (end >= 0) whole = at + end + 1;
            at += bytes.length;
            split(bytes);
          }
          next.bytes = whole;
        } finally {
          await file.close();
        }
      }
    } catch {
      // Compressed or removed meanwhile. The next time finds what became of it.
      return known;
    }
    return this.keep(path, next);
  }
}
