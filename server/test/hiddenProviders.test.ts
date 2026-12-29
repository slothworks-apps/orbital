import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CODEX_ENABLED_KEY } from '@orbital/shared/providers';
import type { Hub } from '../src/api/hub.js';
import { buildServer } from '../src/index.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import { fakeDriver } from './fakeDriver.js';
import { startMacAndRelay, until } from './remoteHarness.js';
import { makeTmpDir } from './tmp.js';

/** A provider switched off in Settings: its sessions are nowhere, and go on. */

let app: FastifyInstance;
let hub: Hub;
let off: boolean;
let other: ReturnType<typeof fakeDriver>;
let work: string;

beforeEach(async () => {
  const dir = makeTmpDir('hidden');
  work = makeTmpDir('hidden-work');
  mkdirSync(join(dir, 'projects'), { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: work });
  off = false;
  other = Object.assign(fakeDriver('other'), { off: () => (off ? 'Other is switched off.' : null) });
  app = await buildServer({
    claudeDir: dir, dbPath: join(dir, 'index.db'), apiToken: 't0ken', drivers: [other], exposeHub: (h: Hub) => { hub = h; },
  });
});
afterEach(() => app.close());

const call = async (method: string, url: string, payload?: unknown) => {
  const res = await app.inject(remoteInjectOptions({ method, url, payload }, 't0ken'));
  return { status: res.statusCode, body: res.json() };
};
const turn = async (on: boolean) => {
  off = !on;
  // The one setting that has the drivers asked again.
  await call('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: String(on) });
};
const listed = async () => (await call('GET', '/api/sessions')).body.sessions.map((s: { id: string }) => s.id);

it('takes its sessions out of everything, tells nothing of them, and brings them back as they stand', async () => {
  const id = (await call('POST', '/api/sessions', { cwd: work, prompt: 'Draw the hero', provider: 'other' })).body.sessionId as string;
  await call('PATCH', '/api/sessions/' + id, { title: 'hero' });
  const frames: { topic: string; event?: string; session?: { id: string; status: string } }[] = [];
  const socket = Object.assign(new EventEmitter(), { send: (data: string) => frames.push(JSON.parse(data)) });
  hub.handleSocket(socket);
  for (const topic of ['sessions', 'errors', `session:${id}`]) socket.emit('message', JSON.stringify({ type: 'subscribe', topic }));
  frames.length = 0;

  const occupants = async () => (await call('GET', `/api/worktree/options?cwd=${work}`)).body.occupants.length;
  expect(await occupants()).toBe(1);

  await turn(false);
  expect(await occupants()).toBe(0);
  expect((await call('GET', '/api/harness/projects')).body.projects).toEqual([]);
  // Its error, of a title nobody could write, goes with it.
  expect(frames).toEqual([{ topic: 'errors', event: 'seen', ids: [], unseen: 0 }, { topic: 'sessions', event: 'remove', sessionId: id }]);
  expect((await call('POST', '/api/errors/seen', { all: true })).status).toBe(200);
  expect((await call('GET', '/api/errors')).body).toEqual({ errors: [], unseen: 0 });
  frames.length = 0;
  expect(await listed()).toEqual([]);
  expect((await call('GET', '/api/sessions/count')).body.total).toBe(0);
  expect((await call('GET', '/api/projects')).body.projects).toEqual([]);
  for (const url of [`/api/sessions/${id}`, `/api/sessions/${id}/messages`, `/api/stats/sessions/${id}`]) {
    expect((await call('GET', url)).status).toBe(404);
  }
  const refused = await call('POST', `/api/sessions/${id}/messages`, { text: 'hello?' });
  expect(refused.status).toBe(422);
  expect(refused.body.message).toContain('Other is switched off.');

  // Only Settings here says how many run on.
  const runningFor = async (device?: string) => {
    const res = await app.inject(remoteInjectOptions({ method: 'GET', url: '/api/providers', ...(device ? { device } : {}) }, 't0ken'));
    return res.json().providers.find((p: { id: string }) => p.id === 'other').running;
  };
  expect(await runningFor()).toBe(1);
  expect(await runningFor('dev-b')).toBeUndefined();

  // It goes on, and asks for something with nobody told.
  await other.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
  hub.publish('sessions', { event: 'status', sessionId: id, status: 'needs_input' });
  hub.publish('errors', { event: 'error', error: { sessionId: id } });
  expect(frames).toEqual([]);

  await turn(true);
  expect(frames.filter((f) => f.topic === 'sessions').map((f) => [f.event, f.session?.id])).toEqual([['upsert', id]]);
  expect(await listed()).toEqual([id]);
  expect((await call('GET', '/api/errors')).body.errors).toMatchObject([{ sessionId: id }]);
  expect((await call('POST', `/api/sessions/${id}/messages`, { text: 'hello again' })).status).toBe(200);
  // The same agent, never ended and started again.
  expect(other.starts).toHaveLength(1);
});

it('hides those another device runs, and shows them again', async () => {
  const closers: (() => unknown)[] = [];
  try {
    let offOnB = false;
    const a = await startMacAndRelay(closers, { name: 'studio', drivers: [fakeDriver('other')] });
    const b = await startMacAndRelay(closers, {
      relayUrl: a.relayUrl, name: 'laptop',
      drivers: [Object.assign(fakeDriver('other'), { off: () => (offOnB ? 'Other is switched off.' : null) })],
    });
    const idB = (await b.api('GET', '/api/remote')).json().macId as string;
    const joined = await b.api('POST', '/api/remote/join', { code: (await a.api('POST', '/api/remote/pair')).json().qr });
    await until(async () => (await a.api('GET', '/api/remote')).json().pendingPair !== null);
    await a.api('POST', '/api/remote/pair/confirm', { accept: true, phone: idB, code: joined.json().code });
    const id = (await a.api('POST', '/api/sessions', { cwd: work, prompt: 'Draw the hero', provider: 'other' })).json().sessionId as string;
    await until(() => b.federation.linkOf(id) !== null, 10_000);
    const onB = async () => [
      (await b.api('GET', '/api/sessions')).json().sessions.length, (await b.api('GET', `/api/sessions/${id}`)).statusCode,
    ];
    expect(await onB()).toEqual([1, 200]);
    offOnB = true;
    await b.api('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'false' });
    expect(await onB()).toEqual([0, 404]);
    offOnB = false;
    await b.api('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'true' });
    expect(await onB()).toEqual([1, 200]);
  } finally {
    for (const c of closers.splice(0).reverse()) await c();
  }
}, 30_000);
