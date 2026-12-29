import { execFile } from 'node:child_process';
import { open, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { watchDir } from '../../watcher/watchDir.js';
import type { TerminalSession, TerminalSessions } from '../types.js';
import { listPage, record, listedThread, type ListedThread } from './protocol.js';
import type { RpcClient } from './rpc.js';
import { threadOfFile } from './usage.js';

/**
 * Threads somebody works in without Orbital: `codex` in a terminal, `codex
 * exec`, an editor. Listed by Codex, and whether one is being worked in is
 * read off its files (adr codex-terminal-sessions-are-watched-by-their-files):
 * no process is asked, so nobody's Codex is held up or kept running by it.
 */

/** Codex holds one of these for as long as a program can write to the thread. A second is refused until it lets go. */
const LOCKS = 'thread-writer-locks';
const LOCK = '.lock';
/** Not `.coordination.lock`, which is Codex's own. */
const threadOfLock = (name: string): string | null => (/^[^.].*\.lock$/.test(name) ? name.slice(0, -LOCK.length) : null);

const SESSIONS = 'sessions';

/** What Codex calls the threads Orbital starts: `clientInfo.name` of `greet`. */
const OWN_ORIGINATOR = 'orbital';

const SOURCES = ['cli', 'vscode', 'exec', 'appServer', 'unknown'];
const PAGE = 100;

/** A write to a thread is several of its files' events. */
const SETTLE_MS = 250;

/** How much of the end of a thread is looked through at a time, and in all, for where its last turn stands. */
const TAIL_BYTES = 256 * 1024;
const TAIL_LIMIT_BYTES = 16 * 1024 * 1024;

/** Of how many threads it is remembered where their last turn stands. */
const STANDINGS_KEPT = 200;

const ASK_HOLDERS_MS = 5_000;

const run = promisify(execFile);

/** The lines Codex writes at a turn's start and at either of its ends. */
const TURN_MARK = /"type":"(task_started|turn_started|task_complete|turn_complete|turn_aborted)"/;
const STARTS = new Set(['task_started', 'turn_started']);

/** Whether the last turn in these lines, newest last, has begun and not ended; null when none is in them. */
export function turnRunsIn(lines: string[]): boolean | null {
  for (const line of [...lines].reverse()) {
    // A mark can be quoted in what a command printed: only a line that is one counts.
    if (!TURN_MARK.test(line)) continue;
    try {
      const entry = record(JSON.parse(line));
      const type = entry?.type === 'event_msg' ? record(entry.payload)?.type : null;
      if (typeof type === 'string' && TURN_MARK.test(`"type":"${type}"`)) return STARTS.has(type);
    } catch {
      // Cut off at the start of what was read, or still being written.
    }
  }
  return null;
}

/** Where the last turn of a thread stood when its file was last looked at, and up to where that was. */
interface Standing {
  at: number;
  runs: boolean;
}

/** `known`: what the last look found, from which it goes on. Null for a file that is not there: nothing writes to such a thread. */
async function turnRuns(path: string, known?: Standing): Promise<Standing | null> {
  let file;
  try {
    file = await open(path, 'r');
    const { size } = await file.stat();
    // Up to the last whole line: the rest is still being written.
    const wholeIn = (buffer: Buffer, bytesRead: number, from: number) => from + buffer.lastIndexOf(0x0a, bytesRead - 1) + 1;
    if (known && known.at <= size && size - known.at <= TAIL_LIMIT_BYTES) {
      if (known.at === size) return known;
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size - known.at), 0, size - known.at, known.at);
      const runs = turnRunsIn(buffer.toString('utf8', 0, bytesRead).split('\n'));
      return { at: wholeIn(buffer, bytesRead, known.at), runs: runs ?? known.runs };
    }
    // Twice as much each time, so that a line cut by one look is whole in the next.
    for (let length = Math.min(TAIL_BYTES, size); ; length = Math.min(length * 2, size)) {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
      const runs = turnRunsIn(buffer.toString('utf8', 0, bytesRead).split('\n'));
      if (runs !== null || length >= size || length >= TAIL_LIMIT_BYTES) {
        return { at: wholeIn(buffer, bytesRead, size - length), runs: runs ?? length < size };
      }
    }
  } catch {
    // Compressed, moved or removed.
    return null;
  } finally {
    await file?.close();
  }
}

/** The inodes somebody has locked, from Linux's `/proc/locks`. A lock of an open file, not of a process, has -1 for the process. */
export const lockedInodes = (locks: string): Set<number> =>
  new Set([...locks.matchAll(/^\d+: \S+\s+\S+\s+\S+ -?\d+ [0-9a-f]+:[0-9a-f]+:(\d+) /gm)].map(([, inode]) => Number(inode)));

/** Of these files, those a program has open. A process that was killed leaves its lock file behind. */
async function heldOf(paths: string[]): Promise<Set<string>> {
  const there = (await Promise.all(paths.map(async (path) => {
    try {
      return { path, real: await realpath(path), inode: (await stat(path)).ino };
    } catch {
      return [];
    }
  }))).flat();
  if (there.length === 0) return new Set();
  try {
    if (process.platform === 'linux') {
      const locked = lockedInodes(await readFile('/proc/locks', 'utf8'));
      return new Set(there.filter(({ inode }) => locked.has(inode)).map(({ path }) => path));
    }
    // It ends with an error when one of the files is open nowhere, having said which are.
    const { stdout } = await run('lsof', ['-w', '-n', '-P', '-F', 'n', '--', ...there.map(({ real }) => real)], { timeout: ASK_HOLDERS_MS })
      .catch((error: { code?: unknown; stdout?: string }) => {
        if (error.code !== 1) throw error;
        return { stdout: error.stdout ?? '' };
      });
    const open = new Set(stdout.split('\n').filter((line) => line.startsWith('n')).map((line) => line.slice(1)));
    return new Set(there.filter(({ real }) => open.has(real)).map(({ path }) => path));
  } catch {
    // Nobody can say, so the files are taken at their word.
    return new Set(there.map(({ path }) => path));
  }
}

const lockOf = (home: string, threadId: string): string => join(home, LOCKS, `${threadId}${LOCK}`);

export interface TerminalThreadsDeps {
  ask<T>(claudeDirId: number | undefined, question: (rpc: RpcClient) => Promise<T>): Promise<T>;
  homeOf(claudeDirId?: number): string;
  /** Orbital itself runs the thread now. */
  runs(threadId: string): boolean;
}

export class TerminalThreads implements TerminalSessions {
  /** The file of each thread that was listed as open, and where its last turn stands. */
  private readonly files = new Map<string, string>();
  /** By the path of the file. */
  private readonly standings = new Map<string, Standing>();
  /**
   * The locks known to be held, by Codex directory, while it is watched: who
   * holds one is a question to the system, and an answer to a thread that is
   * being worked in changes nothing about it. Kept until the lock is heard of
   * or `stillOpen` asks. That one is not held is not kept, since taking up a
   * lock that was left behind changes no file.
   */
  private readonly held = new Map<string, { locks: Set<string>; heard: number }>();

  constructor(private readonly deps: TerminalThreadsDeps) {}

  async list({ claudeDirId, ids }: { claudeDirId?: number; ids?: string[] } = {}): Promise<TerminalSession[]> {
    const threads = await this.deps.ask(claudeDirId, async (rpc) => {
      if (ids === undefined) return allThreads(rpc);
      const pages = Array.from({ length: Math.ceil(ids.length / PAGE) }, (_, i) => ids.slice(i * PAGE, (i + 1) * PAGE));
      return (await Promise.all(pages.map((some) => pageOf(rpc, { includedThreadIds: some })))).flatMap(({ data }) => data);
    });
    const home = this.deps.homeOf(claudeDirId);
    const known = threads.filter((thread) => !thread.ofAnother && !this.deps.runs(thread.id));
    const held = await this.heldIn(home, known.map(({ id }) => lockOf(home, id)));
    const theirs = known.filter(({ id, originator }) => ids !== undefined || originator !== OWN_ORIGINATOR || held.has(lockOf(home, id)));
    return Promise.all(theirs.map(async (thread): Promise<TerminalSession> => {
      const { id, name, preview, cwd, model, source, createdAt, updatedAt, path } = thread;
      const isHeld = held.has(lockOf(home, id));
      return {
        providerSessionId: id, name, firstPrompt: preview, cwd, model, headless: source === 'exec',
        createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
        state: isHeld ? (await this.standsAt(id, path ?? undefined)).state : 'closed',
      };
    }));
  }

  async stillOpen({ claudeDirId, ids }: { claudeDirId?: number; ids: string[] }): Promise<Map<string, { state: 'working' | 'open'; wrote: boolean }>> {
    const home = this.deps.homeOf(claudeDirId);
    for (const id of ids) this.held.get(home)?.locks.delete(lockOf(home, id));
    const held = await this.heldIn(home, ids.map((id) => lockOf(home, id)));
    const open = ids.filter((id) => held.has(lockOf(home, id)));
    return new Map(await Promise.all(open.map(async (id) => [id, await this.standsAt(id, this.files.get(id))] as const)));
  }

  private async heldIn(home: string, locks: string[]): Promise<Set<string>> {
    const known = this.held.get(home);
    const heard = known?.heard;
    const there = locks.filter((lock) => known?.locks.has(lock));
    const found = await heldOf(locks.filter((lock) => !known?.locks.has(lock)));
    // One that was let go while the system was asked would be taken for held until the next look on the clock.
    if (known && known.heard === heard) for (const lock of found) known.locks.add(lock);
    return new Set([...there, ...found]);
  }

  private async standsAt(id: string, path: string | undefined): Promise<{ state: 'working' | 'open'; wrote: boolean }> {
    if (path === undefined) return { state: 'open', wrote: false };
    const before = this.standings.get(path);
    const standing = await turnRuns(path, before);
    this.standings.delete(path);
    this.files.delete(id);
    if (standing) {
      this.standings.set(path, standing);
      this.files.set(id, path);
    }
    for (const kept of [this.standings, this.files]) {
      for (const oldest of kept.keys()) {
        if (kept.size <= STANDINGS_KEPT) break;
        kept.delete(oldest);
      }
    }
    return { state: standing?.runs ? 'working' : 'open', wrote: before !== undefined && standing !== null && standing.at !== before.at };
  }

  watch(claudeDirId: number | undefined, onChange: (providerSessionIds: string[]) => void): () => void {
    const home = this.deps.homeOf(claudeDirId);
    const known = { locks: new Set<string>(), heard: 0 };
    this.held.set(home, known);
    const changed = new Set<string>();
    let settling: NodeJS.Timeout | null = null;
    let ended = false;
    const heard = (id: string | null) => {
      if (ended || id === null || this.deps.runs(id)) return;
      changed.add(id);
      settling ??= setTimeout(() => {
        settling = null;
        const ids = [...changed];
        changed.clear();
        onChange(ids);
      }, SETTLE_MS);
    };
    const inFolder = (folder: string, threadOf: (name: string) => string | null, recursive: boolean, first?: (name: string) => void) => {
      const dir = join(home, folder);
      return watchDir(dir, {
        recursive, onEvent: (path) => {
          if (path === null) return;
          first?.(basename(path));
          heard(threadOf(basename(path)));
        },
        // The first thread of a new Codex directory brings the folder with it.
        onAppear: () => {
          void readdir(dir, { recursive }).then((paths) => { for (const path of paths) heard(threadOf(basename(path))); }, () => {});
        },
      });
    };
    const watches = [inFolder(SESSIONS, threadOfFile, true), inFolder(LOCKS, threadOfLock, false, (name) => {
      known.heard += 1;
      known.locks.delete(join(home, LOCKS, name));
    })];
    return () => {
      ended = true;
      if (this.held.get(home) === known) this.held.delete(home);
      if (settling) clearTimeout(settling);
      for (const watch of watches) watch.close();
    };
  }
}

async function pageOf(rpc: RpcClient, params: object) {
  const page = listPage(await rpc.call('thread/list', {
    ...params, limit: PAGE, sortKey: 'updated_at', sourceKinds: SOURCES,
    // Every provider of models, not only the configured one, and from Codex's index, not its files.
    modelProviders: [], useStateDbOnly: true,
  }), listedThread);
  if (!page) throw new Error('Codex answered with no list of threads');
  return page;
}

async function allThreads(rpc: RpcClient): Promise<ListedThread[]> {
  const all: ListedThread[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof pageOf>> = await pageOf(rpc, cursor !== null ? { cursor } : {});
    all.push(...page.data);
    cursor = page.next === cursor ? null : page.next;
  } while (cursor !== null);
  return all;
}
