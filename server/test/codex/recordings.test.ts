import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPrivate } from '../recordings/clean.js';
import { fakeClock } from '../recordings/clock.js';
import type { Entry as ClaudeEntry } from '../recordings/recording.js';
import { type Entry, readRecording, recordedDir, recordedScenarios } from './recording.js';
import { TOOLS_TOKEN, replay } from './replay.js';
import { SCENARIOS } from './scenarios.js';

/**
 * Real Codex processes with a made-up model, replayed through the driver and
 * the Runner (spec 2026-12-29-codex-a-working-session-design § Tests). A
 * difference means that a Codex session now behaves differently. Where that is
 * the point of a change, write the expected files again and say why in the
 * commit:
 *
 *   UPDATE_RECORDINGS=1 npx vitest run test/codex/recordings.test.ts
 */
const UPDATE = process.env.UPDATE_RECORDINGS === '1';

afterEach(() => {
  vi.useRealTimers();
});

/** The account the scenarios log in to (`account.ts`), as it is left in a recording. */
const MADE_UP_ACCOUNT = { type: 'chatgpt', planType: 'plus', workspaceName: 'Personal' };

/** The one secret a recording may show is the replay's own, and the one account the made-up one, each only as exactly that. */
const withoutStandIn = (files: Entry[][]): Entry[][] =>
  JSON.parse(JSON.stringify(files), (key, value) =>
    // A field with nothing in it names nobody, as the account of a Codex without one.
    ((key === 'Authorization' && value === `Bearer ${TOOLS_TOKEN}`) || (key === 'email' && value === 'removed-email') ||
      (key === 'account' && isDeepStrictEqual(value, MADE_UP_ACCOUNT)) || value === null || value === false ? undefined : value));

describe('recorded Codex sessions', () => {
  it('has a recording of every scenario', () => {
    expect(recordedScenarios()).toEqual(SCENARIOS.map(({ name }) => name).sort());
  });

  it.each(SCENARIOS)('$name comes out as expected', async (scenario) => {
    const dir = recordedDir(scenario.name);
    const { text } = await replay(scenario, readRecording(dir), fakeClock());
    const file = join(dir, 'expected.json');
    if (UPDATE) writeFileSync(file, text);
    if (!existsSync(file)) throw new Error(`${file} is missing; write it with UPDATE_RECORDINGS=1 and read it before it is committed`);
    expect(text).toBe(readFileSync(file, 'utf8'));
  });

  it.each(recordedScenarios())('%s holds nothing private', (name) => {
    expect(findPrivate(withoutStandIn(readRecording(recordedDir(name))) as unknown as ClaudeEntry[][])).toEqual([]);
  });
});
