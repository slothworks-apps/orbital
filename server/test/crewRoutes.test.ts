import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CrewRouteDeps } from '../src/api/crew.js';
import { makeTmpDir } from './tmp.js';

const { registerCrewRoutes } = await import('../src/api/crew.js');
const { buildServer } = await import('../src/index.js');
const { openDb } = await import('../src/db/database.js');
const { crewAssignments, crewMembers, crews, sessions, settings } = await import('../src/db/schema.js');

let app: FastifyInstance;
const role = { id: 'r', name: 'Developer', instructions: '', model: null, access: 'write' as const, mode: null, place: 'shared' as const, territory: [], startsMembers: false };

beforeAll(async () => {
  const claudeDir = makeTmpDir('crew-routes');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  const dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  for (const id of ['lead', 'member', 'other']) {
    db.insert(sessions).values({ id, projectDir: 'p', cwd: claudeDir, title: id, source: 'web', lastAt: Date.now(), purpose: id === 'member' ? 'crew_member' : null }).run();
  }
  db.insert(crews).values({ leadId: 'lead', limit: 3, roles: [role], createdAt: 1 }).run();
  db.insert(crewMembers).values({ sessionId: 'member', leadId: 'lead', parentId: 'lead', role, label: 'Developer', place: 'shared', createdAt: 1 }).run();
  db.insert(crewAssignments).values({ leadId: 'lead', memberId: 'member', role: 'Developer', parentId: 'lead', title: 'T', text: 't', place: 'shared', territory: ['src'], state: 'open', createdAt: 1, openedAt: 1 }).run();
  db.insert(settings).values({ key: 'crew_enabled', value: 'true' }).run();
  db.$client.close();
  app = await buildServer({ claudeDir, dbPath });
});
afterAll(() => app.close());

const listed = async () => (await app.inject('/api/sessions')).json<{ sessions: { id: string }[] }>().sessions.map((s) => s.id).sort();
const post = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, payload });

describe('the crew routes', () => {
  it('list and count no member, and read it from its lead', async () => {
    expect(await listed()).toEqual(['lead', 'other']);
    expect((await app.inject('/api/sessions/count')).json()).toEqual({ total: 2 });
    const view = (await app.inject('/api/sessions/lead/crew')).json<{ members: { label: string; session: { id: string; crewLeadId: string } }[] }>();
    expect(view.members).toMatchObject([{ label: 'Developer', session: { id: 'member', crewLeadId: 'lead' } }]);
    expect((await app.inject('/api/sessions/lead/crew/members/member/messages')).statusCode).toBe(200);
    expect((await app.inject('/api/sessions/other/crew/members/member/messages')).statusCode).toBe(404);
  });

  it('take nothing for a member but through its lead', async () => {
    for (const path of ['messages', 'interrupt', 'permission-mode', 'end', 'decision/x', 'clear']) {
      expect((await post(`/api/sessions/member/${path}`, { text: 'x', mode: 'auto' })).statusCode, path).toBe(409);
    }
    expect((await app.inject({ method: 'PATCH', url: '/api/sessions/member', payload: { title: 'x' } })).statusCode).toBe(409);
    // Past the guard: there is no such decision.
    expect((await post('/api/sessions/lead/crew/members/member/decision/x', { approved: true })).statusCode).toBe(404);
  });

  it('resume no member past its lead', async () => {
    const res = await post('/api/sessions', { resume: 'member', cwd: '/', prompt: 'x', permissionMode: 'bypassPermissions' });
    expect([res.statusCode, res.json<{ error: string }>().error]).toEqual([409, 'crew_member']);
  });

  it('take no answer for the user from an agent', async () => {
    const agents = Fastify();
    registerCrewRoutes(agents, { crew: {}, templates: {}, isAgents: () => true } as unknown as CrewRouteDeps);
    expect((await agents.inject({ method: 'POST', url: '/api/sessions/lead/crew', payload: { propose: true } })).statusCode).toBe(403);
    for (const path of ['proposals/1', 'members/m/decision/x', 'members/m/stop', 'members/m/continue', 'members/m/remove', 'stop-members', 'pause', 'continue']) {
      const res = await agents.inject({ method: 'POST', url: `/api/sessions/lead/crew/${path}`, payload: { approve: true, approved: true } });
      expect(res.statusCode, path).toBe(403);
    }
    await agents.close();
  });

  it('offer a session the templates of its own project, in short', async () => {
    const list = vi.fn(() => [{ id: 4, name: 'Build', description: 'd', leadInstructions: 'long', limit: 3, roles: [role], scope: 'user', updatedAt: 1 }]);
    const own = Fastify();
    registerCrewRoutes(own, {
      crew: { isEnabled: () => true }, templates: { list }, isAgents: () => false, sessionExists: (id: string) => id === 'lead', cwdOf: () => '/repo',
    } as unknown as CrewRouteDeps);
    expect((await own.inject('/api/sessions/lead/crew/templates')).json()).toEqual({
      templates: [{ id: 4, name: 'Build', description: 'd', scope: 'user', limit: 3, roles: ['Developer'] }],
    });
    expect(list).toHaveBeenCalledWith('/repo');
    expect((await own.inject('/api/sessions/none/crew/templates')).statusCode).toBe(404);
    await own.close();
  });

  it('let the user, and no agent, change what a crew is made of', async () => {
    const url = '/api/sessions/lead/crew/setup';
    expect((await app.inject(url)).json()).toMatchObject({ roles: [role], limit: 3, leadInstructions: '' });
    expect((await app.inject({ method: 'PUT', url, payload: { roles: [] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url, payload: { limit: 4 } })).statusCode).toBe(200);
    expect((await app.inject(url)).json()).toMatchObject({ limit: 4 });
    expect((await app.inject('/api/sessions/other/crew/setup')).statusCode).toBe(404);
    const agents = Fastify();
    registerCrewRoutes(agents, { crew: {}, templates: {}, isAgents: () => true } as unknown as CrewRouteDeps);
    expect((await agents.inject({ method: 'PUT', url, payload: { limit: 9 } })).statusCode).toBe(403);
    await agents.close();
  });

  it('give the phone a crew without its long texts', async () => {
    const view = (await app.inject('/api/sessions/lead/crew?brief=1')).json<{ assignments: { title: string; text: string }[] }>();
    expect(view.assignments).toMatchObject([{ title: 'T', text: '' }]);
  });

  it('keep the lead of a crew where it is', async () => {
    for (const [path, body] of [['clear', { startNew: true }], ['rewind', { uuid: 'x', hiddenCount: 0 }], ['fork', { mode: 'handoff' }]] as const) {
      const res = await post(`/api/sessions/lead/${path}`, body);
      expect([res.statusCode, res.json<{ error: string }>().error], path).toEqual([409, 'crew_lead']);
    }
  });

  it('list members as ordinary sessions once Crew is off', async () => {
    const turn = (value: string) => app.inject({ method: 'PATCH', url: '/api/settings', payload: { crew_enabled: value } });
    await turn('false');
    expect(await listed()).toEqual(['lead', 'member', 'other']);
    expect((await app.inject({ method: 'PATCH', url: '/api/sessions/member', payload: { title: 'x' } })).statusCode).toBe(200);
    expect((await app.inject('/api/sessions/lead/crew')).statusCode).toBe(404);
    await turn('true');
    expect(await listed()).toEqual(['lead', 'other']);
  });
});
