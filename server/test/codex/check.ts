import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { findCodex } from '../../src/providers/codex/process.js';
import type { ResponseUsage } from '../../src/providers/types.js';
import type { Output } from '../recordings/output.js';
import { playLive } from './live.js';
import { REPLAY_CWD, REPLAY_FOLDER, REPLAY_HOME, recordedDir } from './recording.js';
import { SCENARIOS } from './scenarios.js';

/**
 * Plays the scenarios with an installed Codex and says where Orbital shows
 * something else than with the recorded one: what a new version breaks,
 * before users find it. Nothing is written. How to read it:
 * docs/ops/record-codex-sessions-for-the-tests.md.
 *
 *   npx tsx test/codex/check.ts [<scenario>]... [--codex <path>]
 */

/** Ids, times and numbers, which differ on every run. */
const VARIES = new Set(['id', 'uuid', 'toolUseId', 'timestamp', 'createdAt', 'durationMs', 'cwd', 'resetsAt']);

/** What the scenarios of the account, of the MCP servers and of the commands read. */
const TOLD_AS_IT_IS = new Set(['loginPage', 'loggedIn', 'account', 'provider', 'mcpServers', 'mcpLogin', 'commands', 'context']);

const UUID = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/g;

/** Without ids in a path; as the cleaner leaves an e-mail, and without the time of day Codex writes into a sentence. */
const neutral = (text: string): string =>
  text.replace(/[\w.]+@example\.com/g, 'removed-email').replace(UUID, 'id').replace(/\b\d{1,2}:\d\d [AP]M\b/g, 'some time');

const line = (kind: string, value: unknown) => `${kind} ${JSON.stringify(value, (key, it) => (VARIES.has(key) ? undefined : it))}`;

/** What the user would notice, a line each. How a text was cut into deltas and what each number was is left out. */
function noticed(entries: Output[]): string[] {
  return entries.flatMap((entry): string[] => {
    if ('hub' in entry) {
      const { payload } = entry;
      if (payload.event === 'message') return [line('row', payload.message)];
      if (payload.event === 'decision_pending') return [line('asks', payload.decision)];
      return payload.event === 'status' ? [line('status', payload.status)] : [];
    }
    if (!('callback' in entry)) return [];
    const { callback, args } = entry;
    if (callback === 'history') return [...args[0].map((row: unknown) => line('history', row)), line('history page', args[1])];
    if (callback === 'models') return args.map((model) => line('model', model));
    if (callback === 'usage') return args[0].map((it: ResponseUsage) => line('took', { ...it, turn: undefined, at: undefined }));
    if (callback === 'helper' || callback === 'rewindRefused') return [line(callback, args[0])];
    if (TOLD_AS_IT_IS.has(callback)) return [line(callback, args)];
    if (callback === 'modes') return [line('modes', args[0])];
    return callback === 'onError' ? [line('error', args[1])] : [];
  });
}

/** The lines of `a` that `b` has not, counting repeated ones. Two things that ran at once may end in either order. */
function without(a: string[], b: string[]): string[] {
  const left = [...b];
  return a.filter((it) => {
    const at = left.indexOf(it);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

async function main(): Promise<boolean> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { codex: { type: 'string' } } });
  const path = findCodex({ override: values.codex });
  if (!path) throw new Error('no codex to check; say where one is with --codex');
  let same = true;
  for (const scenario of SCENARIOS.filter(({ name }) => positionals.length === 0 || positionals.includes(name))) {
    const expected = noticed(JSON.parse(neutral(readFileSync(join(recordedDir(scenario.name), 'expected.json'), 'utf8'))) as Output[]);
    let differences: string[];
    try {
      const { log, cwd, codexHome } = await playLive(scenario, path);
      const now = noticed(JSON.parse(neutral(JSON.stringify(log.entries)).replaceAll(codexHome, REPLAY_HOME).replaceAll(cwd, REPLAY_CWD).replaceAll(dirname(cwd), REPLAY_FOLDER)) as Output[]);
      differences = [...without(expected, now).map((it) => `  - ${it}`), ...without(now, expected).map((it) => `  + ${it}`)];
    } catch (error) {
      differences = [`  ${error instanceof Error ? error.message : String(error)}`];
    }
    if (differences.length > 0) same = false;
    console.log([`${differences.length === 0 ? 'same' : 'DIFFERENT'}  ${scenario.name}`, ...differences].join('\n'));
  }
  return same;
}

main().then(
  (same) => process.exit(same ? 0 : 1),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
