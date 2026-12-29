import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ResponseUsage } from '../../src/providers/types.js';
import { Cleaner } from '../recordings/clean.js';

/**
 * One folder per scenario, one JSONL file per `codex app-server` started in
 * it, one entry per line: everything that crossed its stdio, in the order
 * Orbital saw it (spec 2026-12-29-codex-a-working-session-design § Tests).
 */

export type Message = Record<string, any>;

/** `n` orders the entries of all files together; `t` is the time since the recording began, in milliseconds. */
export type Entry = { n: number; t: number } & (
  | { from: 'codex'; message: Message }
  | { from: 'codex'; exit: string }
  /** A tool of the driver's own that Codex called over HTTP, and what Orbital answered. */
  | { from: 'codex'; call: { name: string; args: unknown; meta?: Message } }
  | { from: 'orbital'; answer: unknown }
  /** What Codex had written down of what a thread took, when the driver looked. Not said, so it has no moment of its own. */
  | { from: 'codex'; took: { thread: string; responses: ResponseUsage[] | null } }
  /** Something the scenario did that Codex heard nothing of, so that the replay does it at the same moment. */
  | { from: 'scenario'; does: string }
  | { from: 'orbital'; message: Message }
  /** Orbital ended its input. */
  | { from: 'orbital'; end: true }
);

/** When every replay begins, and so when a recording is said to have been made. */
export const BEGIN = Date.UTC(2026, 0, 1);

/** Where the project and Codex's own directory are said to be, side by side as they were. */
export const REPLAY_FOLDER = '/work';
export const REPLAY_CWD = `${REPLAY_FOLDER}/project`;
export const REPLAY_HOME = `${REPLAY_FOLDER}/codex`;

const RECORDED = join(import.meta.dirname, 'recorded');

export const recordedDir = (scenario: string) => join(RECORDED, scenario);

export function recordedScenarios(): string[] {
  return readdirSync(RECORDED, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}

export function readRecording(dir: string): Entry[][] {
  const names = existsSync(dir) ? readdirSync(dir).filter((name) => /^\d+\.jsonl$/.test(name)) : [];
  return names.sort((a, b) => parseInt(a) - parseInt(b))
    .map((name) => readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as Entry));
}

export function writeRecording(dir: string, files: Entry[][]): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) if (name.endsWith('.jsonl')) rmSync(join(dir, name));
  files.forEach((entries, i) => {
    writeFileSync(join(dir, `${i + 1}.jsonl`), entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''));
  });
}

/** About the computer or the account, and nothing the driver listens to. */
const LEFT_OUT = /^(?:remoteControl|account|app|skills|externalAgentConfig|fs)\//;

const pick = (from: Message, keys: string[]): Message => Object.fromEntries(keys.filter((key) => key in from).map((key) => [key, from[key]]));

/** The answer to a call, down to what says how the session was set up. The rest lists the computer. */
function reduceAnswer(method: string, result: Message): Message {
  if (method === 'initialize') return { userAgent: String(result.userAgent).split(' ')[0] };
  if (method === 'thread/start' || method === 'thread/resume') {
    return { thread: { id: result.thread.id }, ...pick(result, ['model', 'reasoningEffort', 'approvalPolicy', 'activePermissionProfile', 'collaborationMode']) };
  }
  // The driver reads the names of the user's MCP servers off it, and nothing else.
  if (method === 'config/read') return { config: pick(result.config, ['mcp_servers']) };
  return result;
}

export interface RecordedPlace {
  cwd: string;
  codexHome: string;
  /** The address the made-up model was at. */
  origin: string;
  /** When the recording began. */
  began: number;
}

/** Where the replay's tools are said to be: nothing listens there. */
export const REPLAY_ORIGIN = 'http://127.0.0.1:1';

const MILLISECONDS = /AtMs$/;
const SECONDS = new Set(['startedAt', 'completedAt', 'createdAt', 'updatedAt', 'recencyAt']);

/** The files as they are stored: neutral paths, ids and times, and nothing about the computer. */
export function cleaned(files: Entry[][], place: RecordedPlace): Entry[][] {
  const cleaner = new Cleaner({ paths: [{ path: place.codexHome, as: REPLAY_HOME }, { path: place.cwd, as: REPLAY_CWD }, { path: dirname(place.cwd), as: REPLAY_FOLDER }], words: [] });
  const shift = BEGIN - place.began;
  const value = (it: unknown, key = ''): unknown => {
    if (typeof it === 'string' && key === 'at') return new Date(Date.parse(it) + shift).toISOString();
    if (typeof it === 'string') return cleaner.text(it.replaceAll(place.origin, REPLAY_ORIGIN));
    if (typeof it === 'number' && MILLISECONDS.test(key)) return it + shift;
    if (typeof it === 'number' && SECONDS.has(key)) return Math.floor(it + shift / 1000);
    if (Array.isArray(it)) return it.map((part) => value(part, key));
    if (typeof it !== 'object' || it === null) return it;
    return Object.fromEntries(Object.entries(it).map(([name, part]) => [name, value(part, name)]));
  };
  return files.map((entries) => {
    const methods = new Map<unknown, string>();
    return entries.flatMap((entry): Entry[] => {
      if ('message' in entry) {
        const { message } = entry;
        if (entry.from === 'orbital' && message.method && message.id !== undefined) methods.set(message.id, message.method);
        if (entry.from === 'codex' && message.method && LEFT_OUT.test(message.method)) return [];
        if (entry.from === 'codex' && message.method === 'thread/started') return [];
        if (entry.from === 'codex' && message.result && methods.has(message.id)) {
          return [value({ ...entry, message: { ...message, result: reduceAnswer(methods.get(message.id)!, message.result) } }) as Entry];
        }
      }
      return [value(entry) as Entry];
    });
  });
}
