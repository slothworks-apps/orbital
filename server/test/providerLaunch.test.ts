import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { launchOnMember } from '../src/federation/launch.js';
import { openDb } from '../src/db/database.js';
import { compactionFailures } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import type { ProviderCheck, ProviderDriver } from '../src/providers/types.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import type { ChatMessage } from '../src/types.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir } from './tmp.js';

/** A session of a provider that keeps its conversations itself, from its launch on, against the whole server. */

const MODELS = [
  { id: 'big', name: 'Big', description: '', isDefault: true, takesImages: true, efforts: [{ id: 'low', description: '' }, { id: 'high', description: '' }], defaultEffort: 'low' },
  { id: 'small', name: 'Small', description: '', isDefault: false, takesImages: true, efforts: [{ id: 'low', description: '' }], defaultEffort: 'low' },
];

let app: FastifyInstance;
let work: string;
let dbPath: string;
let other: ReturnType<typeof fakeDriver> & Pick<ProviderDriver, 'off' | 'check' | 'history'>;
let third: ReturnType<typeof fakeDriver>;
let off: string | null;
let check: ProviderCheck;
let conversation: ChatMessage[];
let claude: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const claudeDir = makeTmpDir('launch');
  dbPath = join(claudeDir, 'index.db');
  work = makeTmpDir('launch-work');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  off = null;
  check = { status: 'ready', models: MODELS };
  conversation = [];
  other = Object.assign(fakeDriver('other', ['progressList', 'helperQueries']), {
    off: () => off,
    check: async () => check,
    history: { page: async () => ({ rows: conversation, before: null }) },
  });
  third = fakeDriver('third', ['helperQueries']);
  claude = vi.fn(() => { throw new Error('Claude was asked'); });
  app = await buildServer({
    claudeDir, dbPath, apiToken: 't0ken', drivers: [other, third], queryFn: claude as any, titleQueryFn: claude as any,
  });
});

afterEach(async () => {
  await app.close();
  expect(claude).not.toHaveBeenCalled();
});

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject(remoteInjectOptions({ method, url, payload }, 't0ken'));
  return { status: res.statusCode, body: res.json() };
};
const launch = (body: object = {}) =>
  call('POST', '/api/sessions', { cwd: work, prompt: 'Fix the login', provider: 'other', model: 'big', effort: 'high', ...body });
const shapeOf = async (id: string) => (await call('GET', `/api/sessions/${id}`)).body.session;

describe('a launch on a provider that keeps its conversations', () => {
  it('starts on what was asked and is on the map under its first message', async () => {
    const { status, body } = await launch({ permissionMode: 'look' });
    expect(status).toBe(201);
    expect(other.starts).toMatchObject([{ sessionId: body.sessionId, model: 'big', effort: 'high', permissionMode: 'look' }]);
    const listed = (await call('GET', '/api/sessions')).body.sessions;
    expect(listed).toMatchObject([{ id: body.sessionId, provider: 'other', effort: 'high', title: 'Fix the login', permissionMode: 'look' }]);
  });

  it.each([
    ['another provider\'s model', { model: 'opus' }, 400, 'unknown_model'],
    ['an effort the model lacks', { model: 'small' }, 400, 'invalid_effort'],
    ['a provider that is not there', { provider: 'later' }, 422, 'provider_unavailable'],
    ['what the provider lacks', { progressList: true }, 422, 'unsupported_by_provider'],
  ])('refuses %s, and leaves nothing behind', async (_what, asked, status, error) => {
    await call('PATCH', '/api/settings', { progress_list_enabled: 'true' });
    expect(await launch(asked)).toMatchObject({ status, body: { error } });
    expect(other.starts).toEqual([]);
    expect((await call('GET', '/api/sessions')).body.sessions).toEqual([]);
  });

  it('is refused with the reason while the provider is off or not ready', async () => {
    off = 'It is off.';
    expect(await launch()).toMatchObject({ status: 422, body: { error: 'provider_unavailable', message: 'It is off.' } });
    off = null;
    check = { status: 'not_logged_in', message: 'Log in first.' };
    expect(await launch()).toMatchObject({ status: 422, body: { message: 'Log in first.' } });
  });

  it('goes on in the same conversation with the same effort after it slept, and a fresh one keeps the choice', async () => {
    const { sessionId } = (await launch()).body;
    await other.hosts[0].emit({ type: 'providerSession', id: 'thread-1' });
    await other.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
    await vi.waitFor(async () => expect((await shapeOf(sessionId)).status).toBe('needs_input'));
    await call('POST', `/api/sessions/${sessionId}/end`);
    expect((await call('POST', `/api/sessions/${sessionId}/messages`, { text: 'Go on' })).status).toBe(200);
    expect(other.starts[1]).toMatchObject({ resume: sessionId, providerSessionId: 'thread-1', model: 'big', effort: 'high' });
    const cleared = await call('POST', `/api/sessions/${sessionId}/clear`, { startNew: true });
    expect(cleared.status).toBe(200);
    expect(other.starts[2]).toMatchObject({ model: 'big', effort: 'high' });
    expect(other.starts[2].resume).toBeUndefined();
  });

  it('is started again only once its last process is gone, by however many messages at once', async () => {
    const begin = other.start.bind(other);
    let alive = 0;
    let most = 0;
    other.start = (start, host) => {
      const session = begin(start, host);
      most = Math.max(most, ++alive);
      // It takes its time to go.
      return { ...session, close: () => { setTimeout(() => { alive--; session.close(); }, 30); } };
    };
    const { sessionId } = (await launch()).body;
    await other.hosts[0].emit({ type: 'providerSession', id: 'thread-1' });
    await other.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
    await call('POST', `/api/sessions/${sessionId}/end`);
    const sent = await Promise.all(['one', 'two'].map((text) => call('POST', `/api/sessions/${sessionId}/messages`, { text })));
    expect(sent.map(({ status }) => status)).toEqual([200, 200]);
    expect(other.starts).toHaveLength(2);
    expect(most).toBe(1);
  });

  it('takes a model with an effort, and drops one the new model lacks', async () => {
    const { sessionId } = (await launch()).body;
    expect((await call('POST', `/api/sessions/${sessionId}/model`, { model: 'small', effort: 'high' })).body.error).toBe('invalid_effort');
    expect((await call('POST', `/api/sessions/${sessionId}/model`, { model: 'small' })).status).toBe(200);
    expect(await shapeOf(sessionId)).toMatchObject({ model: 'small', effort: 'low' });
  });
});

describe('a session that starts another', () => {
  it('hands its model, effort and mode on to its own kind alone', async () => {
    await launch({ permissionMode: 'auto' });
    const spawn = other.starts[0].tools.spawn!;
    const parent = other.starts[0].sessionId;
    expect(spawn.providers!().map(({ id }) => id)).toEqual(['claude', 'other', 'third']);
    await spawn(parent, { prompt: 'help' });
    expect(other.starts[1]).toMatchObject({ model: 'big', effort: 'high', permissionMode: 'auto' });
    await spawn(parent, { prompt: 'help', model: 'small' });
    expect(other.starts[2]).toMatchObject({ model: 'small', permissionMode: 'auto' });
    expect(other.starts[2].effort).toBeUndefined();
    await spawn(parent, { prompt: 'help', provider: 'third' });
    expect(third.starts[0]).toMatchObject({ permissionMode: 'auto' });
    expect(third.starts[0].model).toBeUndefined();
    expect(third.starts[0].effort).toBeUndefined();
    await expect(spawn(parent, { prompt: 'help', provider: 'later' })).rejects.toThrow('does not know the provider "later"');
    await expect(spawn(parent, { prompt: 'help', effort: 'max' })).rejects.toThrow('has no effort "max"');
    expect(other.starts).toHaveLength(3);
  });
});

describe('a launch on another member', () => {
  const launchOn = async (listed: { status: number; body: unknown }, body: object) => {
    const sent: string[] = [];
    const answer = await launchOnMember(async (method, path) => {
      sent.push(`${method} ${path}`);
      return method === 'GET' ? listed : { status: 201, body: { sessionId: 'x' } };
    }, body);
    return { sent, answer };
  };
  const SENT = 'POST /api/sessions';
  const providers = (status: string) => ({ status: 200, body: { providers: [{ id: 'other', name: 'Other', status, message: 'It is off there.' }] } });

  it('sends Claude\'s as it always did', async () => {
    expect((await launchOn({ status: 404, body: null }, { prompt: 'x' })).sent).toEqual([SENT]);
    expect((await launchOn({ status: 404, body: null }, { prompt: 'x', provider: 'claude' })).sent).toEqual([SENT]);
  });

  it('sends one of another provider only to a member that has it, never as Claude\'s', async () => {
    const other = { prompt: 'x', provider: 'other' };
    expect((await launchOn(providers('ready'), other)).sent).toEqual(['GET /api/providers', SENT]);
    for (const listed of [{ status: 403, body: { error: 'not_allowed' } }, { status: 404, body: null }, { status: 200, body: { providers: [] } }, providers('off')]) {
      const { sent, answer } = await launchOn(listed, other);
      expect(sent).toEqual(['GET /api/providers']);
      expect(answer).toMatchObject({ status: 422, body: { error: 'provider_unavailable' } });
    }
    const offline = { status: 409, body: { error: 'member_offline' } };
    expect((await launchOn(offline, other)).answer).toBe(offline);
  });
});

describe('a conversation without a transcript file', () => {
  it('is read from the provider wherever the whole of it is, and says so when it cannot be', async () => {
    const { sessionId } = (await launch()).body;
    await other.hosts[0].emit({ type: 'providerSession', id: 'thread-1' });
    conversation = [
      { id: 'a', role: 'user', text: 'Fix the login', timestamp: '2026-01-01T00:00:00.000Z' },
      { id: 'b', role: 'tool_use', toolName: 'show', toolUseId: 'b', timestamp: '2026-01-01T00:00:01.000Z' },
    ];
    expect((await call('GET', `/api/sessions/${sessionId}/messages`)).body.messages.map((m: ChatMessage) => m.id)).toEqual(['a', 'b']);
    expect((await call('GET', `/api/sessions/${sessionId}/messages?before=b`)).body).toEqual({ messages: [conversation[0]] });
    expect((await call('GET', `/api/sessions/${sessionId}/media`)).status).toBe(200);
    expect((await call('GET', `/api/sessions/${sessionId}/walkthrough/summary`)).status).toBe(200);
    const db = openDb(dbPath);
    db.insert(compactionFailures).values({ id: 'c', sessionId, at: Date.parse('2026-01-01T00:00:00.500Z'), trigger: 'manual' }).run();
    db.$client.close();
    expect((await call('GET', `/api/sessions/${sessionId}/messages`)).body.messages.map((m: ChatMessage) => m.role)).toEqual(['user', 'compaction', 'tool_use']);
    other.history!.page = async () => { throw new Error('it is not there'); };
    expect(await call('GET', `/api/sessions/${sessionId}/messages`)).toMatchObject({ status: 503, body: { error: 'history_unavailable' } });
  });
});
