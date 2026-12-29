import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { findProgram, npmProgramDirs, onWindowsDrive } from '../../env/findProgram.js';
import { isExecutableFile } from '../../env/shell.js';
import { versionOf } from './protocol.js';
import { RpcClient, lineSplitter, type RpcHandlers } from './rpc.js';

/** The oldest Codex the driver was tried with (`server/test/codex/recorded`). */
export const LOWEST_CODEX_VERSION = '0.180.0';

/** How long Codex may take to answer while it starts. */
const START_TIMEOUT_MS = 30_000;

/** How long after its exit the rest of its output is waited for: something it started can hold the pipe open. */
const DRAIN_MS = 1000;

/** How much of the end of stderr is kept, for the message of a failure. */
const STDERR_KEPT = 2000;

/** Codex cannot run here, said so that the user can do something about it. */
export class CodexUnavailableError extends Error {
  constructor(
    message: string,
    readonly status: 'not_found' | 'too_old' | 'failed' = 'failed',
    /** Of the Codex that was found, where it is why. */
    readonly version: string | null = null,
  ) {
    super(message);
  }
}

/**
 * The `codex` to run: the path from the settings, or the first one on the
 * PATH, which `applyLoginShellPath` has made the login shell's, or where npm
 * puts it. A path that
 * names nothing runnable is null, never another `codex` than the user asked for.
 */
export function findCodex({ override = '', pathVar = process.env.PATH, home = homedir(), isExecutable = isExecutableFile }: {
  override?: string;
  pathVar?: string;
  home?: string;
  isExecutable?: (path: string) => boolean;
} = {}): string | null {
  const given = override.trim();
  if (given) return isExecutable(given) ? given : null;
  return findProgram('codex', { pathVar, home, isExecutable, alsoIn: npmProgramDirs(home), skip: onWindowsDrive() });
}

/** One `codex app-server`, or a recording in its place. */
export interface AppServer {
  write(line: string): void;
  /** Ends its input, at which it exits. */
  end(): void;
  kill(): void;
  /** Resolves once it is gone and all it wrote was read; `why` says how it went. Never rejects. */
  readonly exited: Promise<{ why: string }>;
}

/** Starts one and gives each line it writes to `onLine`, none before this returns. */
export type StartAppServer = (onLine: (line: string) => void) => AppServer;

/** Orbital's variables hold paths and tokens that open its own API; Claude's hold its keys and logins. */
const NOT_FOR_CODEX = /^(?:ORBITAL_|ANTHROPIC_|CLAUDE)/;

/**
 * The PATH for the `codex` at `program`. From npm it is a script of Node's,
 * which is beside it: where that directory was not on the PATH, there may be
 * no Node on it either, or another. One that was keeps its place, so that
 * the commands Codex runs find what the user's own would.
 */
function pathFor(program: string, pathVar = ''): string {
  const dir = dirname(program);
  return pathVar.split(delimiter).includes(dir) ? pathVar : [dir, pathVar].filter(Boolean).join(delimiter);
}

/** The environment Codex and every command it runs get, however Claude is paid for. */
export function codexEnv(env: NodeJS.ProcessEnv, codexHome?: string, program?: string): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(([name]) => !NOT_FOR_CODEX.test(name));
  return { ...Object.fromEntries(kept), ...(codexHome ? { CODEX_HOME: codexHome } : {}), ...(program ? { PATH: pathFor(program, env.PATH) } : {}) };
}

/** The Codex directory a process gets: the one named, or the one Codex takes by itself. */
export const codexHomeOf = (env: NodeJS.ProcessEnv, codexHome = '', home = homedir()): string =>
  codexHome || env.CODEX_HOME || join(home, '.codex');

/** How long a process may take to end by itself once its input has. */
const END_MS = 10_000;

/** Ends a process that nobody needs any more, one that hangs too. */
export function letGo(server: AppServer): void {
  server.end();
  const late = setTimeout(() => server.kill(), END_MS);
  late.unref();
  void server.exited.then(() => clearTimeout(late));
}

export function startAppServer({ path, env }: { path: string; env: NodeJS.ProcessEnv }): StartAppServer {
  return (onLine) => {
    // A group of its own: `codex` from npm is a script that runs the real one,
    // and killing the script alone would leave that running.
    const child = spawn(path, ['app-server'], { env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    child.stdout.on('data', lineSplitter(onLine));
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_KEPT); });
    // Written to after it died: the exit says so.
    child.stdin.on('error', () => {});
    const exited = new Promise<{ why: string }>((resolve) => {
      child.on('error', (error) => resolve({ why: `Codex could not be started: ${error.message}` }));
      const done = (code: number | null, signal: string | null) => {
        const last = stderr.trim();
        resolve({ why: `Codex ended ${signal ? `by ${signal}` : `with code ${code}`}${last ? `: ${last}` : ''}` });
      };
      child.on('close', done);
      child.on('exit', (code, signal) => { setTimeout(() => done(code, signal), DRAIN_MS).unref(); });
    });
    return {
      write: (line) => { if (child.stdin.writable) child.stdin.write(`${line}\n`); },
      end: () => { child.stdin.end(); },
      kill: () => {
        child.stdin.destroy();
        if (child.pid === undefined) return;
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // The group is gone already.
        }
      },
      exited,
    };
  };
}

function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number));
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && a[at] < b[at];
}

/** `work`, or a failure once it has taken longer than a starting Codex may. */
export async function whileStarting<T>(what: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CodexUnavailableError(`Codex did not answer in time (${what})`)), START_TIMEOUT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A Codex that is up, spoken to. */
export interface Connection {
  rpc: RpcClient;
  server: AppServer;
}

/** Starts the process. Nothing may be asked of it before `greet`. */
export function connect(start: StartAppServer, handlers: RpcHandlers): Connection {
  // Both ways round: the server hands lines to the client, the client writes to the server.
  const link: { rpc?: RpcClient } = {};
  const server = start((line) => link.rpc?.line(line));
  const rpc = new RpcClient((line) => server.write(line), {
    ...handlers,
    failed: (error) => {
      handlers.failed?.(error);
      server.kill();
    },
  });
  link.rpc = rpc;
  void server.exited.then(({ why }) => rpc.disconnect(why));
  return { rpc, server };
}

/** The handshake, which answers with Codex's version. Rejects for one too old to be worked with, saying which one is needed. */
export async function greet(rpc: RpcClient): Promise<string | null> {
  const answer = await whileStarting('initialize', rpc.call('initialize', {
    clientInfo: { name: 'orbital', title: 'Orbital', version: '1' },
    // The permission profiles, the MCP approvals and the history pages are behind this.
    capabilities: { experimentalApi: true, requestAttestation: false },
  }));
  const version = versionOf(answer);
  if (version !== null && isOlder(version, LOWEST_CODEX_VERSION)) {
    throw new CodexUnavailableError(`Codex ${version} is too old for Orbital, which needs ${LOWEST_CODEX_VERSION} or newer.`, 'too_old', version);
  }
  rpc.notify('initialized');
  return version;
}
