import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { query } from '@anthropic-ai/claude-agent-sdk';
import type { QueryFn } from '../../src/runner/runner.js';
import { Cleaner, findPrivate } from './clean.js';
import { OutputLog } from './output.js';
import { identityOf, recordingEnv, recordingProfile } from './profile.js';
import { errorText, readRecording, recordedDir, writeRecording } from './recording.js';
import { Recorder } from './recorder.js';
import { SCENARIOS } from './scenarios/index.js';
import { play, type Scenario } from './stage.js';

/**
 * Records a scenario with real Claude sessions, or cleans one recorded before
 * again. How to use it: docs/ops/record-claude-sessions-for-the-tests.md.
 *
 *   npx tsx test/recordings/record.ts <scenario> --config-dir <folder> [--private <text>]...
 *   npx tsx test/recordings/record.ts <scenario> --config-dir <folder> --from <raw folder>
 */

/** No single wait of these scenarios is anywhere near this long. */
const GIVE_UP_AFTER_MS = 3 * 60_000;

/** Beside the raw files: the folder they were recorded in, which a second cleaning has to look for as well. */
const CWD_FILE = 'cwd.txt';

/** Records into a fresh folder outside the repository and returns it: what is in it has not been cleaned. */
async function record(scenario: Scenario, configDir: string): Promise<string> {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'recording-')));
  const cwd = join(folder, 'project');
  const raw = join(folder, 'raw');
  mkdirSync(cwd);
  mkdirSync(raw);
  writeFileSync(join(raw, CWD_FILE), cwd);
  for (const [name, content] of Object.entries(scenario.files ?? {})) writeFileSync(join(cwd, name), content);

  const log = new OutputLog();
  const recorder = new Recorder(query as unknown as QueryFn, log, GIVE_UP_AFTER_MS);
  try {
    await play(scenario, recorder, log, { cwd, configDir, env: recordingEnv(process.env) });
  } finally {
    // Also after a failure: what was said until then shows why.
    writeRecording(raw, recorder.files);
    console.log(`raw recording, not cleaned: ${raw}`);
  }
  return raw;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'config-dir': { type: 'string' },
      from: { type: 'string' },
      private: { type: 'string', multiple: true },
    },
  });
  const scenario = SCENARIOS.find((s) => s.name === positionals[0]);
  if (!scenario) throw new Error(`say which scenario: ${SCENARIOS.map((s) => s.name).join(', ')}`);
  const configDir = recordingProfile(values['config-dir']);
  // Before anything is recorded: without an account to look for, nothing could be cleaned.
  identityOf(configDir, '/');

  const raw = values.from ?? (await record(scenario, configDir));
  if (!existsSync(join(raw, CWD_FILE))) throw new Error(`${raw} is not a raw recording`);
  const identity = identityOf(configDir, readFileSync(join(raw, CWD_FILE), 'utf8'), values.private);
  const cleaned = new Cleaner(identity).clean(readRecording(raw));
  const problems = findPrivate(cleaned, identity);
  if (problems.length > 0) {
    throw new Error(`the cleaned recording still holds something private, so it was not stored:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }
  const dir = recordedDir(scenario.name);
  writeRecording(dir, cleaned);
  console.log(`cleaned recording: ${dir}\nread every line of it, then write its expected output`);
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(errorText(err));
    process.exit(1);
  },
);
