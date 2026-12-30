import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The recording format (spec 2026-12-29-more-than-one-ai-provider-design §
 * Step 1): one folder per scenario, one JSONL file per query the scenario
 * started, one entry per line — everything that crossed between Orbital and
 * the Claude Agent SDK, in the order Orbital saw it.
 */

/** Which callback the SDK made: `canUseTool`, or a hook by its place in `Options.hooks`. */
export type CallbackRef = 'canUseTool' | { event: string; matcher: number; hook: number };

/** What the SDK gave Orbital. The replay hands these over itself. */
export type FromSdk =
  | { kind: 'message'; message: Record<string, any> }
  /** The answer to the control call with this `id`. */
  | { kind: 'answer'; id: number; result?: unknown; error?: string }
  | { kind: 'callback'; id: number; callback: CallbackRef; args: unknown[] }
  /** The SDK aborted the signal it gave the callback with this `id`. */
  | { kind: 'abort'; id: number }
  | { kind: 'end' }
  | { kind: 'throw'; error: string };

/** What Orbital gave the SDK. The replay holds at each until Orbital has really done it. */
export type FromOrbital =
  | { kind: 'start'; sessionId: string; options: ShownOptions }
  | { kind: 'sent'; message: Record<string, any> }
  | { kind: 'inputEnd' }
  | { kind: 'call'; id: number; method: string; args: unknown[] }
  /** What Orbital answered the callback with this `id`. */
  | { kind: 'reply'; id: number; result?: unknown; error?: string };

/**
 * `n` orders the entries of all files of a scenario together — a fork runs
 * beside the session it came from — and `t` is the time since the recording
 * began, in milliseconds: what the replay's clock is set by.
 */
export type Entry = { n: number; t: number } & (FromSdk | FromOrbital);

const FROM_ORBITAL: ReadonlySet<string> = new Set<FromOrbital['kind']>(['start', 'sent', 'inputEnd', 'call', 'reply']);

export function isFromOrbital(entry: Entry): entry is { n: number; t: number } & FromOrbital {
  return FROM_ORBITAL.has(entry.kind);
}

/** The control methods of a query the recorder writes down and the replay offers. */
export const CONTROL_METHODS = [
  'interrupt', 'setModel', 'setPermissionMode', 'getContextUsage', 'supportedCommands', 'supportedModels', 'stopTask',
  'mcpServerStatus', 'reconnectMcpServer', 'toggleMcpServer', 'reloadPlugins', 'mcpAuthenticate', 'close',
] as const;

/** The start options that may be stored. */
export interface ShownOptions {
  cwd?: unknown;
  permissionMode?: unknown;
  model?: unknown;
  resume?: unknown;
  forkSession?: unknown;
  resumeSessionAt?: unknown;
  resumeDropsTurn?: unknown;
  allowedTools?: unknown;
  disallowedTools?: unknown;
  /** Event and matcher of each hook, `PreToolUse:Bash`. */
  hooks?: string[];
  mcpServers?: string[];
}

/**
 * A fixed list, never "everything but": `env` is the server's whole
 * environment, and an option added later must not be stored by default.
 */
export function shownOptions(options: Record<string, any>): ShownOptions {
  const shown: ShownOptions = {
    cwd: options.cwd,
    permissionMode: options.permissionMode,
    model: options.model,
    resume: options.resume,
    forkSession: options.forkSession,
    resumeSessionAt: options.resumeSessionAt,
    resumeDropsTurn: options.resumeDropsTurn,
    allowedTools: options.allowedTools,
    disallowedTools: options.disallowedTools,
    hooks: Object.entries((options.hooks ?? {}) as Record<string, Array<{ matcher?: string }>>).flatMap(([event, matchers]) =>
      matchers.map((m) => `${event}:${m.matcher ?? '*'}`),
    ),
    mcpServers: Object.keys((options.mcpServers ?? {}) as object),
  };
  return plain(shown);
}

/** The id a query runs under: the one Orbital pinned, or the resumed session's. */
export function sessionIdOf(options: Record<string, any>): string {
  return String(options.sessionId ?? options.resume);
}

/** A copy as JSON holds it, so nothing changed later reaches what was kept. */
export function plain<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const RECORDED_DIR = join(import.meta.dirname, 'recorded');

export function recordedDir(scenario: string): string {
  return join(RECORDED_DIR, scenario);
}

export function recordedScenarios(): string[] {
  return readdirSync(RECORDED_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
}

/** The files of one folder in the order their queries were started. */
export function readRecording(dir: string): Entry[][] {
  const names = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d+\.jsonl$/.test(f)) : [];
  if (names.length === 0) throw new Error(`no recording in ${dir}`);
  return names.sort((a, b) => parseInt(a) - parseInt(b)).map((name) => {
    const entries = readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean).map((line, i) => {
      try {
        return JSON.parse(line) as Entry;
      } catch {
        throw new Error(`${join(dir, name)}:${i + 1} is not JSON`);
      }
    });
    if (entries[0]?.kind !== 'start') throw new Error(`${join(dir, name)} does not begin with a start`);
    return entries;
  });
}

/** Replaces the recording in `dir`, leaving its expected output alone. */
export function writeRecording(dir: string, files: Entry[][]): void {
  mkdirSync(dir, { recursive: true });
  for (const name of readdirSync(dir)) if (name.endsWith('.jsonl')) rmSync(join(dir, name));
  files.forEach((entries, i) => {
    writeFileSync(join(dir, `${i + 1}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(''));
  });
}
