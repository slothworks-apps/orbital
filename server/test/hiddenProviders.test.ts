import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { CODEX_ENABLED_KEY } from '@orbital/shared/providers';
import type { Hub } from '../src/api/hub.js';
import { buildServer } from '../src/index.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import { fakeDriver } from './fakeDriver.js';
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

  await turn(false);
  expect(frames).toEqual([{ topic: 'sessions', event: 'remove', sessionId: id }]);
  expect(await listed()).toEqual([]);
  expect((await call('GET', '/api/sessions/count')).body.total).toBe(0);
  expect((await call('GET', '/api/projects')).body.projects).toEqual([]);
  for (const url of [`/api/sessions/${id}`, `/api/sessions/${id}/messages`, `/api/stats/sessions/${id}`]) {
    expect((await call('GET', url)).status).toBe(404);
  }
  const refused = await call('POST', `/api/sessions/${id}/messages`, { text: 'hello?' });
  expect(refused.status).toBe(422);
  expect(refused.body.message).toContain('Other is switched off.');

  // It goes on, and asks for something with nobody told.
  await other.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
  hub.publish('sessions', { event: 'status', sessionId: id, status: 'needs_input' });
  hub.publish('errors', { event: 'error', error: { sessionId: id } });
  expect(frames).toHaveLength(1);

  await turn(true);
  expect(frames.slice(1).filter((f) => f.topic === 'sessions').map((f) => [f.event, f.session?.id])).toEqual([['upsert', id]]);
  expect(await listed()).toEqual([id]);
  expect((await call('POST', `/api/sessions/${id}/messages`, { text: 'hello again' })).status).toBe(200);
  // The same agent, never ended and started again.
  expect(other.starts).toHaveLength(1);
});
