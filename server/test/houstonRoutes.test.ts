import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOUSTON_SETTING } from '@orbital/shared/houston';
import { askHouston } from '../src/houston/ask.js';
import { registerHoustonRoutes, type HoustonDeps } from '../src/houston/routes.js';
import { DEVICE_HEADER } from '../src/remote/inject.js';

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const session = (id: string, over: Partial<ReturnType<HoustonDeps['sessions']>[number]> = {}) => ({
  id, title: `Title ${id}`, cwd: '/w/relay', lastAt: 1, tagIds: [], status: 'idle' as const, asks: false, source: 'web', sameAccount: true, ...over,
});

function serve(over: Partial<HoustonDeps> = {}, settings: Record<string, string> = {}) {
  const stored: Record<string, string> = { [HOUSTON_SETTING.enabled]: 'true', ...settings };
  const ask = vi.fn<HoustonDeps['ask']>(async () => ({ text: '{"none":true}' }));
  const record = vi.fn();
  app = Fastify();
  registerHoustonRoutes(app, {
    settings: { get: (key) => stored[key] ?? '' }, ask, errors: { record },
    projects: () => [{ cwd: '/w/relay', last: { provider: 'claude', model: 'opus', effort: null }, lastUsed: {} }],
    sessions: () => [session('a')], tags: () => [], harnesses: () => [], models: async () => [], mayStart: () => true,
    ...over,
  });
  const post = (payload: object, headers: Record<string, string> = {}) => app!.inject({ method: 'POST', url: '/api/command', payload, headers });
  return { ask, record, post };
}

describe('POST /api/command', () => {
  it('asks nothing of the model while the switch is off', async () => {
    const { ask, post } = serve({}, { [HOUSTON_SETTING.enabled]: 'false' });
    expect((await post({ text: 'x', sessionId: null })).json()).toEqual({ error: 'off' });
    expect(ask).not.toHaveBeenCalled();
  });

  it('sends no title of another account\'s session, and nothing from a temporary folder', async () => {
    const { ask, post } = serve({
      sessions: () => [session('a'), session('b', { title: 'Secret plan', sameAccount: false }), session('c', { title: 'Scratch', cwd: '/tmp/x' })],
    });
    const elsewhere = [
      { id: 'm1', title: 'Queue', cwd: '/w/push', machine: { id: 'd', name: 'Air' }, state: 'idle', tagIds: [] },
      { id: 'm2', title: 'Other agent', cwd: '/w/push', machine: { id: 'd', name: 'Air' }, state: 'idle', tagIds: [], provider: 'codex' },
      { id: 'bad' },
    ];
    expect((await post({ text: 'x', sessionId: 'a', elsewhere })).statusCode).toBe(200);
    const prompt = ask.mock.calls[0][0];
    expect(prompt).toContain('Title a');
    expect(prompt).toContain('Queue');
    for (const hidden of ['Secret plan', 'Scratch', 'Other agent']) expect(prompt).not.toContain(hidden);
  });

  it('offers no start to a device without the grant', async () => {
    const { ask, post } = serve({ mayStart: () => false });
    await post({ text: 'x', sessionId: null }, { [DEVICE_HEADER]: 'phone' });
    expect(ask.mock.calls[0][1].systemPrompt).not.toContain('start_session');
    await post({ text: 'x', sessionId: null });
    expect(ask.mock.calls[1][1].systemPrompt).toContain('start_session');
  });

  it('passes the limit on with its reset, and an answer it cannot use as a failure', async () => {
    const limited = serve({ ask: async () => ({ error: 'limit', until: 5 }) });
    expect((await limited.post({ text: 'x', sessionId: null })).json()).toEqual({ error: 'limit', until: 5 });
    await app!.close();
    const garbled = serve({ ask: async () => ({ text: 'Sure! I will.' }) });
    const answer = await garbled.post({ text: 'x', sessionId: null });
    expect([answer.statusCode, answer.json()]).toEqual([502, { error: 'failed' }]);
    expect(garbled.record).toHaveBeenCalledOnce();
  });

  it('refuses an empty command and a follow-up of no known shape', async () => {
    const { ask, post } = serve();
    for (const body of [{}, { text: '  ' }, { text: 'x', after: { kind: 'other', command: 'y' } }]) {
      expect((await post(body)).statusCode).toBe(400);
    }
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('askHouston', () => {
  const run = (messages: unknown[], after?: () => never) => askHouston(async function* () {
    yield* messages as never[];
    after?.();
  }, 'p', { systemPrompt: 's', timeoutMs: 1000 });
  const said = (text: string, error?: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...(error ? { error } : {}) });

  it('answers the text', async () => {
    expect(await run([said('{}'), { type: 'result', is_error: false }])).toEqual({ text: '{}' });
  });

  it('tells a used-up limit, with its reset, from a lost login', async () => {
    const rejected = { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1_800_000_000 } };
    expect(await run([rejected, said('limit', 'rate_limit'), { type: 'result', is_error: true }])).toEqual({ error: 'limit', until: 1_800_000_000_000 });
    expect(await run([said('log in', 'authentication_failed')], () => { throw new Error('exited with code 1'); })).toEqual({ error: 'signed_out' });
  });

  it('ends a call that does not answer in time', async () => {
    const never = askHouston(async function* ({ options }) {
      await new Promise((_, reject) => (options.abortController as AbortController).signal.addEventListener('abort', () => reject(new Error('aborted'))));
      yield {} as never;
    }, 'p', { systemPrompt: 's', timeoutMs: 10 });
    expect(await never).toEqual({ error: 'timeout' });
  });
});
