/**
 * The second layer of a round's check (spec 2027-01-02-standing-agents-design §
 * What it may do): one small shell script per program a round may reach, on
 * the PATH its shell starts with. Each asks the check (`shimCheck.ts`, built as
 * `standingCheck.mjs` for the app) by the same rules as the text check, and
 * then runs the real program, found on the PATH without the shim folder, so
 * nothing calls itself. What a round calls through `sh -c`, `xargs`, `find
 * -exec`, a pipe into a shell or `env` reaches the real program, so it is judged.
 * Not a sandbox: a program named by its absolute path is not on the PATH.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SHIMMED_PROGRAMS, type RoundBounds } from './rules.js';

/** The command that runs the check, as words: the built file in the app, the source under tsx in development. */
function checkerWords(): string[] {
  const here = fileURLToPath(import.meta.url);
  if (here.endsWith('index.mjs')) return [process.execPath, join(dirname(here), 'standingCheck.mjs')];
  const loader = createRequire(import.meta.url).resolve('tsx/esm');
  return [process.execPath, '--import', pathToFileURL(loader).href, join(dirname(here), 'shimCheck.ts')];
}

const quote = (word: string): string => `'${word.replace(/'/g, `'\\''`)}'`;

function scriptFor(program: string, dir: string, check: readonly string[]): string {
  return [
    '#!/bin/sh',
    `ELECTRON_RUN_AS_NODE=1 ${check.map(quote).join(' ')} ${quote(dir)} ${quote(program)} "$@" || exit $?`,
    '_orbital_path=',
    'IFS=:',
    `for _d in $PATH; do [ "$_d" = ${quote(dir)} ] || _orbital_path="$_orbital_path:$_d"; done`,
    'unset IFS',
    `_real=$(PATH="\${_orbital_path#:}" command -v ${quote(program)}) || { echo ${quote(`${program}: not found`)} >&2; exit 127; }`,
    'exec "$_real" "$@"',
    '',
  ].join('\n');
}

/** Writes the round's folder: its frozen bounds and one shim per program. Returns the folder. */
export function makeShims(root: string, sessionId: string, bounds: RoundBounds): string {
  const dir = join(root, sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeBounds(dir, bounds);
  const check = checkerWords();
  for (const program of SHIMMED_PROGRAMS) writeFileSync(join(dir, program), scriptFor(program, dir, check), { mode: 0o755 });
  return dir;
}

/** Rewrites what the check reads, when a round's bounds are narrowed. */
export function writeBounds(dir: string, bounds: RoundBounds): void {
  writeFileSync(join(dir, 'bounds.json'), JSON.stringify(bounds), { mode: 0o600 });
}

export function removeShims(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * The command with the shim folder first on its PATH. Its shell first runs a
 * snapshot of the user's own setup, which sets PATH again, so a PATH given to
 * the session's environment is not enough: the folder goes into the command.
 */
export function withShimPath(dir: string, command: string): string {
  return `export PATH=${quote(dir)}:"$PATH"\n${command}`;
}

/**
 * Wraps a `PreToolUse` hook of the session's Bash calls so that the command it
 * lets through runs with the shims first. A refusal passes unchanged, and so
 * does a call that is not Bash.
 */
export function shimPathHook(dir: string, hook: HookCallback): HookCallback {
  return async (input, toolUseId, options) => {
    const result = await hook(input, toolUseId, options);
    if (input.hook_event_name !== 'PreToolUse' || input.tool_name !== 'Bash') return result;
    const out = result as { hookSpecificOutput?: { permissionDecision?: string; updatedInput?: unknown } };
    if (out.hookSpecificOutput?.permissionDecision !== undefined) return result;
    const base = (out.hookSpecificOutput?.updatedInput ?? input.tool_input) as Record<string, unknown> | undefined;
    if (typeof base?.command !== 'string') return result;
    return {
      ...out,
      hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { ...base, command: withShimPath(dir, base.command) } },
    };
  };
}
