import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { eq } from 'drizzle-orm';
import { registerGalaxyRoutes } from '../src/api/galaxies.js';
import { openDb } from '../src/db/database.js';
import { galaxies, sessionColumns, sessions } from '../src/db/schema.js';
import { GalaxyService, suggestGalaxyName } from '../src/galaxies/service.js';
import type { SessionRow, SessionStatus } from '../src/types.js';

/** Sessions of one group's worth of work (spec 2026-12-29-galaxy-design). */
function setup(settings: Record<string, string> = { galaxies_enabled: 'true' }) {
  const db = openDb(':memory:');
  let at = 0;
  const add = (id: string, more: Partial<typeof sessions.$inferInsert> = {}) =>
    db.insert(sessions).values({ id, projectDir: 'p', cwd: '/w/app', title: id, source: 'web', firstAt: ++at, ...more }).run();
  const row = (id: string) => db.select(sessionColumns).from(sessions).where(eq(sessions.id, id)).get() as SessionRow;
  const end = (id: string) => db.update(sessions).set({ endedAt: 1 }).where(eq(sessions.id, id)).run();
  const service = new GalaxyService({
    db, setting: (key) => settings[key], isOpen: (r) => r.ended_at === null, branchOf: () => null,
  });
  return { db, add, row, end, service };
}

describe('a session started by another', () => {
  it('joins its parent\'s group whatever the switch says', () => {
    const { add, row, service } = setup({ galaxies_enabled: 'true', group_spawned_sessions: 'false' });
    for (const id of ['a', 'b', 'child']) add(id);
    const galaxy = service.create(['a', 'b'])!;
    expect(service.joinParent('a', 'child')).toBe(true);
    expect(row('child').galaxy_id).toBe(galaxy.id);
  });

  it('makes a group named after a parent that has none, unless the switch is off', () => {
    const on = setup();
    for (const id of ['parent', 'child']) on.add(id);
    expect(on.service.joinParent('parent', 'child')).toBe(true);
    expect(on.db.select({ name: galaxies.name }).from(galaxies).all()).toEqual([{ name: 'parent' }]);
    const off = setup({ galaxies_enabled: 'true', group_spawned_sessions: 'false' });
    for (const id of ['parent', 'child']) off.add(id);
    expect(off.service.joinParent('parent', 'child')).toBe(false);
    expect(off.row('child').galaxy_id).toBeNull();
  });

  it('makes none with a parent the user took out, until the user groups it again', () => {
    const { add, service } = setup();
    for (const id of ['a', 'b', 'c', 'child', 'second']) add(id);
    const galaxy = service.create(['a', 'b', 'c'])!;
    service.takeOut('a');
    expect(service.joinParent('a', 'child')).toBe(false);
    service.add(galaxy.id, ['a']);
    expect(service.joinParent('a', 'second')).toBe(true);
  });

  it('asks the switch when the parent is the last one left of its group', () => {
    const settings: Record<string, string> = { galaxies_enabled: 'true', group_spawned_sessions: 'false' };
    const { add, end, row, service } = setup(settings);
    for (const id of ['a', 'b', 'child', 'second']) add(id);
    const galaxy = service.create(['a', 'b'])!;
    end('b');
    expect(service.joinParent('a', 'child')).toBe(false);
    settings.group_spawned_sessions = 'true';
    expect(service.joinParent('a', 'second')).toBe(true);
    expect(row('second').galaxy_id).toBe(galaxy.id);
  });
});

describe('a group', () => {
  it('takes its sessions out of the ones they were in, and one left empty is dropped', () => {
    const { db, add, row, service } = setup();
    for (const id of ['a', 'b']) add(id);
    service.create(['a', 'b'], 'first');
    const second = service.create(['a', 'b'], ' second \n')!;
    expect(second.name).toBe('second');
    expect(row('a').galaxy_id).toBe(second.id);
    expect(db.select({ name: galaxies.name }).from(galaxies).all()).toEqual([{ name: 'second' }]);
  });

  it('is not made of one session, nor of one that is not there', () => {
    const { add, service } = setup();
    add('a');
    expect(service.create(['a', 'a'])).toBeNull();
    expect(service.create(['a', 'gone'])).toBeNull();
  });

  it('gives its place to the session a Clear starts', () => {
    const { add, row, service } = setup();
    for (const id of ['a', 'b', 'fresh']) add(id);
    const galaxy = service.create(['a', 'b'])!;
    service.succeed('a', 'fresh');
    expect(row('fresh').galaxy_id).toBe(galaxy.id);
    expect(row('a').galaxy_id).toBeNull();
  });
});

describe('the suggested name', () => {
  const member = (title: string, branch: string | null = null) => ({ title, branch, cwd: '/w/app' });
  it('is the shared branch, else the first title, else the folder', () => {
    expect(suggestGalaxyName([member('x', 'feat/checkout'), member('y', 'feat/checkout')])).toBe('checkout');
    expect(suggestGalaxyName([member('', 'feat/a'), member('y', 'feat/b')])).toBe('y');
    expect(suggestGalaxyName([member(''), member('')])).toBe('app');
  });
});

it('ends what Orbital runs and leaves a terminal\'s alone, saying what it cut off', async () => {
  const { add, end, service } = setup();
  add('working'); add('idle'); add('over'); add('terminal', { source: 'terminal' });
  const galaxy = service.create(['working', 'idle', 'over', 'terminal'])!;
  end('over');
  const status: Record<string, SessionStatus> = { working: 'working', idle: 'idle', over: 'ended', terminal: 'working' };
  const ended: string[] = [];
  const app = Fastify();
  registerGalaxyRoutes(app, {
    galaxies: service, sessionExists: () => true, failed: () => {}, publish: () => {},
    statusOf: (row) => status[row.id], sourceOf: (row) => row.source,
    end: async (row) => { ended.push(row.id); },
  });
  const res = await app.inject({ method: 'POST', url: `/api/galaxies/${galaxy.id}/end` });
  expect(res.json()).toEqual({ ended: ['working', 'idle'], cutOff: ['working'] });
  expect(ended).toEqual(['working', 'idle']);
  await app.close();
});

it('leaves a session that is not shown alone: it is neither ended nor told of', async () => {
  const { db, add } = setup();
  add('a'); add('b'); add('hidden', { provider: 'codex' });
  const service = new GalaxyService({
    db, setting: () => 'true', isOpen: (r) => r.provider !== 'codex', branchOf: () => null,
  });
  const galaxy = service.create(['a', 'b', 'hidden'])!;
  const ended: string[] = [];
  const published: string[] = [];
  const app = Fastify();
  registerGalaxyRoutes(app, {
    galaxies: service, sessionExists: () => true, failed: () => {}, publish: (id) => { published.push(id); },
    statusOf: () => 'working', sourceOf: (r) => r.source, end: async (r) => { ended.push(r.id); },
  });
  await app.inject({ method: 'PATCH', url: `/api/galaxies/${galaxy.id}`, payload: { name: 'other' } });
  const res = await app.inject({ method: 'POST', url: `/api/galaxies/${galaxy.id}/end` });
  expect(res.json()).toEqual({ ended: ['a', 'b'], cutOff: ['a', 'b'] });
  expect(ended).toEqual(['a', 'b']);
  expect(published).toEqual(['a', 'b']);
  await app.close();
});

it('takes a group apart for good, and says when there is none', async () => {
  const { db, add, row, service } = setup();
  for (const id of ['a', 'b']) add(id);
  const app = Fastify();
  registerGalaxyRoutes(app, {
    galaxies: service, sessionExists: (id) => id !== 'gone', failed: () => {}, publish: () => {},
    statusOf: () => 'idle', sourceOf: (r) => r.source, end: async () => {},
  });
  const call = async (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    (await app.inject({ method, url, ...(payload ? { payload } : {}) })).statusCode;
  expect(await call('POST', '/api/galaxies', { sessionIds: ['a'] })).toBe(400);
  expect(await call('POST', '/api/galaxies', { sessionIds: ['a', 'b'] })).toBe(201);
  const id = row('a').galaxy_id!;
  expect(await call('POST', `/api/galaxies/${id}/sessions`, { sessionIds: ['gone'] })).toBe(404);
  expect(await call('PATCH', `/api/galaxies/${id}`, { name: ' ' })).toBe(400);
  expect(await call('PATCH', '/api/galaxies/none', { name: 'x' })).toBe(404);
  expect(await call('DELETE', `/api/galaxies/${id}`)).toBe(200);
  expect(row('a')).toMatchObject({ galaxy_id: null, ungrouped_at: expect.any(Number) });
  expect(db.select().from(galaxies).all()).toEqual([]);
  expect(await call('DELETE', `/api/galaxies/${id}`)).toBe(404);
  await app.close();
});
