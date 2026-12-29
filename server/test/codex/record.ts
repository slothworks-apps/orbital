import { parseArgs } from 'node:util';
import { findCodex } from '../../src/providers/codex/process.js';
import { playLive } from './live.js';
import { recordedDir, writeRecording } from './recording.js';
import { SCENARIOS } from './scenarios.js';

/**
 * Records the scenarios with an installed Codex and a made-up model: no
 * account, no network. How to use it: docs/ops/record-codex-sessions-for-the-tests.md.
 *
 *   npx tsx test/codex/record.ts [<scenario>]... [--codex <path>]
 */
async function main(): Promise<void> {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { codex: { type: 'string' } } });
  const path = findCodex({ override: values.codex });
  if (!path) throw new Error('no codex to record with; say where one is with --codex');
  const unknown = positionals.filter((name) => !SCENARIOS.some((s) => s.name === name));
  if (unknown.length > 0) throw new Error(`no such scenario: ${unknown.join(', ')}; there are ${SCENARIOS.map((s) => s.name).join(', ')}`);
  for (const scenario of SCENARIOS.filter(({ name }) => positionals.length === 0 || positionals.includes(name))) {
    const { files } = await playLive(scenario, path);
    writeRecording(recordedDir(scenario.name), files);
    console.log(`recorded ${scenario.name}`);
  }
  console.log('Now write the expected output with UPDATE_RECORDINGS=1, and read what changed.');
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
