import { describe, it, expect, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { buildServer } from '../src/index.js';
import { makeTmpDir } from './tmp.js';

/**
 * The context arc's numerator across the whole chain, the one place the
 * pieces meet: SDK stream -> Runner.onContextUsed -> sessions row ->
 * toApiSession -> GET /api/sessions (spec `context-fill-arc`). The unit
 * tests prove each link; only this proves index.ts joined them, and that the
 * number survives into the snapshot the map reads rather than only onto a
 * per-session topic nobody is subscribed to.
 *
 * Only Orbital's own sessions can have one at all — a terminal session's
 * transcript is indexed, and the indexer extracts no usage.
 */

/**
 * Fake SDK that ends a turn with usage, then compacts when released.
 *
 * The turn is three API calls, as a real turn with two tool round-trips is,
 * and the `result` carries their sum the way the SDK's does. Only the last
 * call's 153_500 is a window reading; the 411_500 on the result is a
 * billing total (fix: context-arc-summed-the-whole-turn).
 */
function fakeQueryFnCompacting(postTokens?: number) {
  let release!: () => void;
  const compacted = new Promise<void>((resolve) => { release = resolve; });
  const fn = ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
    const sid = options?.sessionId ?? options?.resume;
    const call = (id: string, ctx: number) => ({
      type: 'assistant', session_id: sid, parent_tool_use_id: null,
      message: {
        id, role: 'assistant', content: [{ type: 'text', text: 'x' }],
        usage: { input_tokens: 1_000, cache_read_input_tokens: ctx - 3_500, cache_creation_input_tokens: 2_000, output_tokens: 500 },
      },
    });
    async function* gen() {
      for await (const _ of prompt) {
        yield { type: 'system', subtype: 'init', session_id: sid };
        yield call('c1', 128_000);
        yield call('c2', 130_000);
        yield call('c3', 153_500);
        yield {
          type: 'result', subtype: 'success', session_id: sid,
          usage: {
            input_tokens: 3_000, cache_read_input_tokens: 401_000,
            cache_creation_input_tokens: 6_000, output_tokens: 1_500,
          },
        };
        await compacted;
        yield {
          type: 'system', subtype: 'compact_boundary', session_id: sid,
          compact_metadata: {
            trigger: 'manual', pre_tokens: 153_500,
            ...(postTokens === undefined ? {} : { post_tokens: postTokens }),
          },
        };
      }
    }
    return gen() as any;
  };
  return { fn, release };
}

function tempClaudeDir() {
  const claudeDir = makeTmpDir('context-e2e');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  return { claudeDir, dbPath: join(claudeDir, 'index.db') };
}

async function sessionOf(app: any, id: string) {
  const res = await app.inject({ method: 'GET', url: '/api/sessions' });
  return res.json().sessions.find((s: { id: string }) => s.id === id);
}

describe('context used tokens, end to end', () => {
  it('lands on the session snapshot after a turn and shrinks at a compaction', async () => {
    const { claudeDir, dbPath } = tempClaudeDir();
    const sdk = fakeQueryFnCompacting(24_000);
    const app = await buildServer({ claudeDir, dbPath, queryFn: sdk.fn as any });
    try {
      const created = await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/w', prompt: 'go', permissionMode: 'acceptEdits' },
      });
      const { sessionId } = created.json();

      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.contextUsedTokens).toBe(153_500);
      }, { timeout: 3000 });

      sdk.release();

      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.contextUsedTokens).toBe(24_000);
      }, { timeout: 3000 });
    } finally {
      await app.close();
    }
  });

  it('clears it when the compaction does not say how much survived', async () => {
    const { claudeDir, dbPath } = tempClaudeDir();
    const sdk = fakeQueryFnCompacting(undefined);
    const app = await buildServer({ claudeDir, dbPath, queryFn: sdk.fn as any });
    try {
      const created = await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/w', prompt: 'go', permissionMode: 'acceptEdits' },
      });
      const { sessionId } = created.json();
      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.contextUsedTokens).toBe(153_500);
      }, { timeout: 3000 });

      sdk.release();

      // Null rather than the pre-compaction figure: a full arc after a
      // /compact is the exact lie this branch exists to avoid.
      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.contextUsedTokens).toBeNull();
      }, { timeout: 3000 });
    } finally {
      await app.close();
    }
  });
  it('carries the window it compacts against, until its model changes', async () => {
    const { claudeDir, dbPath } = tempClaudeDir();
    const sdk = fakeQueryFnCompacting(24_000);
    const fn = (given: any) => Object.assign(sdk.fn(given), {
      getContextUsage: async () => ({ totalTokens: 153_500, rawMaxTokens: 400_000 }),
      setModel: async () => {}, applyFlagSettings: async () => {},
    });
    const app = await buildServer({ claudeDir, dbPath, queryFn: fn as any });
    try {
      const { sessionId } = (await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/w', prompt: 'go', permissionMode: 'acceptEdits' },
      })).json();
      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.compactWindow).toBe(400_000);
      }, { timeout: 3000 });

      const refused = await app.inject({ method: 'POST', url: `/api/sessions/${sessionId}/messages`, payload: { text: '/autocompact 500k' } });
      expect(refused.json()).toEqual({ error: 'local_command' });

      const switched = await app.inject({ method: 'POST', url: `/api/sessions/${sessionId}/model`, payload: { model: 'haiku' } });
      expect(switched.statusCode).toBe(200);
      expect((await sessionOf(app, sessionId)).compactWindow).toBeNull();
    } finally {
      sdk.release();
      await app.close();
    }
  });

  it('keeps that window when the same model is set again (a change of effort), and drops it when the setting changes', async () => {
    const { claudeDir, dbPath } = tempClaudeDir();
    const sdk = fakeQueryFnCompacting(24_000);
    const fn = (given: any) => Object.assign(sdk.fn(given), {
      getContextUsage: async () => ({ totalTokens: 153_500, rawMaxTokens: 400_000 }),
      setModel: async () => {}, applyFlagSettings: async () => {},
    });
    const app = await buildServer({ claudeDir, dbPath, queryFn: fn as any });
    try {
      const { sessionId } = (await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/w', prompt: 'go', permissionMode: 'acceptEdits', model: 'opus' },
      })).json();
      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.compactWindow).toBe(400_000);
      }, { timeout: 3000 });

      const same = await app.inject({ method: 'POST', url: `/api/sessions/${sessionId}/model`, payload: { model: 'opus' } });
      expect(same.statusCode).toBe(200);
      expect((await sessionOf(app, sessionId)).compactWindow).toBe(400_000);

      await app.inject({ method: 'PATCH', url: '/api/settings', payload: { auto_compact_window: '600000' } });
      expect((await sessionOf(app, sessionId)).compactWindow).toBeNull();
    } finally {
      sdk.release();
      await app.close();
    }
  });

  it('carries the window this device learned for the model that ran', async () => {
    // Another group member, or the phone, may never have run this model and
    // knows no window for it; the session has to bring its own.
    const { claudeDir, dbPath } = tempClaudeDir();
    const fn = ({ prompt, options }: { prompt: AsyncIterable<any>; options: any }) => {
      const sid = options?.sessionId ?? options?.resume;
      async function* gen() {
        for await (const _ of prompt) {
          yield { type: 'system', subtype: 'init', session_id: sid, model: 'claude-unseeded-9' };
          yield {
            type: 'assistant', session_id: sid, parent_tool_use_id: null,
            message: { id: 'c1', role: 'assistant', content: [{ type: 'text', text: 'x' }], usage: { input_tokens: 40_000, output_tokens: 10 } },
          };
          yield {
            type: 'result', subtype: 'success', session_id: sid,
            usage: { input_tokens: 40_000, output_tokens: 10 },
            modelUsage: { 'claude-unseeded-9': { contextWindow: 640_000 } },
          };
        }
      }
      return gen() as any;
    };
    const app = await buildServer({ claudeDir, dbPath, queryFn: fn as any });
    try {
      const created = await app.inject({
        method: 'POST', url: '/api/sessions',
        payload: { cwd: '/w', prompt: 'go', permissionMode: 'acceptEdits' },
      });
      const { sessionId } = created.json();
      await vi.waitFor(async () => {
        expect((await sessionOf(app, sessionId))?.contextWindow).toBe(640_000);
      }, { timeout: 3000 });
    } finally {
      await app.close();
    }
  });
});
