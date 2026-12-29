import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPrivate } from './recordings/clean.js';
import { fakeClock } from './recordings/clock.js';
import { readRecording, recordedDir, recordedScenarios } from './recordings/recording.js';
import { replay } from './recordings/replay.js';
import { SCENARIOS, handWritten } from './recordings/scenarios/index.js';
import { makeTmpDir } from './tmp.js';

/**
 * Real Claude sessions, replayed through the Runner (spec
 * 2026-12-29-more-than-one-ai-provider-design § Step 1). A difference means
 * that a Claude session now behaves differently. Where that is the point of a
 * change, write the expected files again and say why in the commit:
 *
 *   UPDATE_RECORDINGS=1 npx vitest run test/recordings.test.ts
 */
const UPDATE = process.env.UPDATE_RECORDINGS === '1';

afterEach(() => {
  vi.useRealTimers();
});

describe('recorded Claude sessions', () => {
  it.each(recordedScenarios())('%s comes out as expected', async (name) => {
    const scenario = [...SCENARIOS, handWritten].find((s) => s.name === name);
    if (!scenario) throw new Error(`recorded/${name} has no scenario`);
    const dir = recordedDir(name);
    const { text } = await replay(scenario, readRecording(dir), fakeClock(), makeTmpDir('recordings'));
    const file = join(dir, 'expected.json');
    if (UPDATE) writeFileSync(file, text);
    if (!existsSync(file)) throw new Error(`${file} is missing; write it with UPDATE_RECORDINGS=1 and read it before it is committed`);
    expect(text).toBe(readFileSync(file, 'utf8'));
  });

  // A second look at what was committed, for a file edited or added past the
  // record script. It knows no names here, only what is private on sight.
  it.each(recordedScenarios())('%s holds nothing private', (name) => {
    expect(findPrivate(readRecording(recordedDir(name)))).toEqual([]);
  });
});
