import { appendFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LONG_INPUT_TOKENS, cheapestOf, costOfRequest } from '../../src/providers/codex/prices.js';
import { UsageFiles } from '../../src/providers/codex/usage.js';

/** What a recording cannot hold: the files themselves, as Codex leaves them over time. */

const MAIN = '01a2c39e-f5c5-7510-954f-7d2fef04fa72';
const CHILD = '01a2c39e-f5de-79e2-840f-3e8b97ea344d';
const OTHER = '01a2c39e-f739-7601-89c1-ab0afd05f76f';

let home: string;
let day: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'codex-usage-'));
  day = join(home, 'sessions', '2026', '12', '29');
  mkdirSync(day, { recursive: true });
});
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const meta = (payload: object) => `${JSON.stringify({ type: 'session_meta', payload })}\n`;
const took = (thread: string, id: string, { input = 100, turn = 't', model = 'gpt-6-luna' } = {}) => `${JSON.stringify({
  timestamp: `2026-12-29T10:00:0${id}.000Z`, type: 'token_usage_record',
  payload: { thread_id: thread, turn_id: turn, response_id: id, model, usage: { input_tokens: input, output_tokens: 1 } },
})}\n`;
const ids = async (files: UsageFiles) => (await files.of(home, MAIN))?.map(({ id, by }) => [id.split(':')[1], by]);

describe('what Codex wrote down of what its answers took', () => {
  it('is read on from where it was, a line that is still being written the next time', async () => {
    const files = new UsageFiles();
    const path = join(day, `rollout-2026-12-29T11-00-00-${MAIN}.jsonl`);
    const third = took(MAIN, '3');
    writeFileSync(path, meta({}) + took(MAIN, '1') + third.slice(0, 40));
    expect(await ids(files)).toEqual([['1', 'session']]);
    appendFileSync(path, third.slice(40) + took(MAIN, '4'));
    expect(await ids(files)).toEqual([['1', 'session'], ['3', 'session'], ['4', 'session']]);
  });

  it('is found in the compressed and the archived files, those of a rewind and those of whoever the session started', async () => {
    mkdirSync(join(home, 'archived_sessions'));
    writeFileSync(join(home, 'archived_sessions', `rollout-2026-12-29T11-00-00-${MAIN}.jsonl.zst`), zstdCompressSync(Buffer.from(meta({}) + took(MAIN, '1'))));
    writeFileSync(join(day, `rollout-2026-12-29T11-00-00-${MAIN}_${OTHER}.jsonl`), meta({}) + took(MAIN, '3'));
    writeFileSync(join(day, `rollout-2026-12-29T11-00-01-${CHILD}.jsonl.zst`),
      zstdCompressSync(Buffer.from(meta({ source: { subagent: { thread_spawn: { parent_thread_id: MAIN } } } }) + took(CHILD, '2'))));
    writeFileSync(join(day, `rollout-2026-12-29T11-00-02-${OTHER}.jsonl`), meta({ source: 'cli' }) + took(OTHER, '4'));
    expect(await ids(new UsageFiles())).toEqual([['1', 'session'], ['2', 'subagent'], ['3', 'session']]);
  });

  it('does without a compressed file that cannot be read', async () => {
    writeFileSync(join(day, `rollout-2026-12-29T11-00-00-${MAIN}.jsonl`), meta({}) + took(MAIN, '1'));
    // Opening it fails, as it does for one removed since it was listed.
    const broken = join(day, `rollout-2026-12-29T11-00-01-${CHILD}.jsonl.zst`);
    symlinkSync(join(home, 'gone'), broken);
    mkdirSync(join(day, `rollout-2026-12-29T11-00-02-${MAIN}_${OTHER}.jsonl.zst`));
    expect(await ids(new UsageFiles())).toEqual([['1', 'session']]);
  });

  const opens = (turn: string, model: string) => `${JSON.stringify({ timestamp: '2026-12-29T10:00:00.000Z', type: 'turn_context', payload: { turn_id: turn, model } })}\n`;

  it('says which model a turn of the session ended on, or began on when it was cut off, not what those it started ran on', async () => {
    writeFileSync(join(day, `rollout-2026-12-29T11-00-00-${MAIN}.jsonl`), meta({}) + opens('a', 'gpt-6-luna') + took(MAIN, '1', { turn: 'a' }) + opens('b', 'gpt-6-luna')
      + took(MAIN, '2', { turn: 'b' }) + took(MAIN, '3', { turn: 'b', model: 'gpt-6-sol' }) + opens('cut', 'gpt-6-sol'));
    writeFileSync(join(day, `rollout-2026-12-29T11-00-01-${CHILD}.jsonl`),
      meta({ source: { subagent: { thread_spawn: { parent_thread_id: MAIN } } } }) + took(CHILD, '4', { turn: 'c' }));
    expect([...await new UsageFiles().modelsOf(home, MAIN)]).toEqual([['a', 'gpt-6-luna'], ['b', 'gpt-6-sol'], ['cut', 'gpt-6-sol']]);
  });

  it('is not known for a conversation whose Codex did not write it, or that is gone', async () => {
    writeFileSync(join(day, `rollout-2026-12-29T11-00-00-${MAIN}.jsonl`), `${meta({})}{"type":"response_item","payload":{"role":"assistant"}}\n`);
    expect(await new UsageFiles().of(home, MAIN)).toBeNull();
    expect(await new UsageFiles().of(home, CHILD)).toBeNull();
  });
});

describe('the estimate of a price', () => {
  const tokens = { input: 0, cachedInput: 0, cacheWrite: 0, output: 1_000_000 };

  it('takes the long rates for the whole of a request with more input, whatever kind the input is of', () => {
    expect(costOfRequest('gpt-6.2-sol', { ...tokens, input: LONG_INPUT_TOKENS })).toBeCloseTo(LONG_INPUT_TOKENS * 2e-6 + 10);
    expect(costOfRequest('gpt-6.2-sol', { ...tokens, input: 1, cachedInput: LONG_INPUT_TOKENS })).toBeCloseTo(LONG_INPUT_TOKENS * 0.2e-6 + 15, 3);
  });

  it('is not there for a model that is not on the list, whatever it is called', () => {
    for (const model of ['gpt-6.4-sol', 'gpt-6-sol-mini', 'toString']) expect(costOfRequest(model, tokens)).toBeNull();
    expect(cheapestOf(['gpt-6-sol', 'gpt-6-nova', 'gpt-6-luna'])).toBe('gpt-6-luna');
    expect(cheapestOf(['gpt-6-nova'])).toBeNull();
  });
});
