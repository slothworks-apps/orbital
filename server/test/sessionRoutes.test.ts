import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type * as fastifyModule from 'fastify';
import type * as guardModule from '../src/api/providerGuard.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir } from './tmp.js';

/**
 * What a session's provider is asked for (adr
 * operations-a-provider-lacks-are-refused-in-one-hook), from two sides: no
 * session route is left out of the guard unnoticed, and Orbital's own
 * questions refuse without the guard too.
 */

const { routes } = vi.hoisted(() => ({ routes: new Set<string>() }));

vi.mock('fastify', async (original) => {
  const actual = await original<typeof fastifyModule>();
  const create = actual.default as unknown as (opts?: FastifyServerOptions) => FastifyInstance;
  return {
    ...actual,
    default: (opts?: FastifyServerOptions) => {
      const app = create(opts);
      app.addHook('onRoute', (route) => {
        for (const method of [route.method].flat()) routes.add(`${method} ${route.url}`);
      });
      return app;
    },
  };
});
// The whole server without the guard: what is left is what a question refuses by itself.
vi.mock('../src/api/providerGuard.js', async (original) => ({
  ...(await original<typeof guardModule>()), registerProviderGuard: () => {},
}));

const { buildServer } = await import('../src/index.js');
const { NEEDS, isGuarded } = await import('../src/api/providerGuard.js');
const { openDb } = await import('../src/db/database.js');
const { sessions, settings } = await import('../src/db/schema.js');

/** Every session route that asks nothing of the agent. A new one goes here or into `NEEDS`. */
const ASKS_NOTHING: string[] = [
  // Asks the registry in the route: there is no session yet, or one it resumes.
  'POST /api/sessions',
  // Starts a Claude session, from the Claude transcript a member sent.
  'POST /api/sessions/fork-in',

  // Reads: Orbital's rows, the transcript on disk, git, the connected editor.
  'GET /api/sessions',
  'GET /api/sessions/count',
  'GET /api/sessions/defaults',
  'GET /api/sessions/harness-templates',
  'GET /api/sessions/retention-preview',
  'GET /api/sessions/:id',
  'GET /api/sessions/:id/alert',
  'GET /api/sessions/:id/crew',
  'GET /api/sessions/:id/crew/members/:memberId/messages',
  'GET /api/sessions/:id/crew/setup',
  'GET /api/sessions/:id/crew/templates',
  'GET /api/sessions/:id/fork-check',
  'GET /api/sessions/:id/harness',
  'GET /api/sessions/:id/harness/steps/:index/diff',
  'GET /api/sessions/:id/ide/diagnostics',
  'GET /api/sessions/:id/ide/open-files',
  'GET /api/sessions/:id/media',
  'GET /api/sessions/:id/messages',
  'GET /api/sessions/:id/notes',
  'GET /api/sessions/:id/progress-calls',
  'GET /api/sessions/:id/relocation',
  'GET /api/sessions/:id/subagents/:toolUseId/messages',
  'GET /api/sessions/:id/tasks/:taskId/output',
  'GET /api/sessions/:id/terminals',
  'GET /api/sessions/:id/views/:toolUseId',
  'GET /api/sessions/:id/views/:toolUseId/data',
  'GET /api/sessions/:id/walkthrough',
  'GET /api/sessions/:id/walkthrough/summary',
  'GET /api/sessions/:id/worktree',

  // Changes what is Orbital's own.
  'PATCH /api/sessions/:id',
  'PUT /api/sessions/:id/tags',
  'PUT /api/sessions/:id/pinned',
  'PUT /api/sessions/:id/alert',
  'POST /api/sessions/:id/alert/proposals/:proposalId/allow',
  'POST /api/sessions/:id/alert/proposals/:proposalId/decline',
  'DELETE /api/sessions/:id/notes/:noteId',
  'POST /api/sessions/:id/notes/:noteId/restore',
  'POST /api/sessions/:id/view-domains',
  'POST /api/sessions/:id/attachments',
  'POST /api/sessions/:id/reopen',
  'DELETE /api/sessions/:id/galaxy',

  // The crew service asks the registry before it sends anybody on; a member's own route is asked again.
  'POST /api/sessions/:id/crew/continue',
  'POST /api/sessions/:id/crew/pause',
  'POST /api/sessions/:id/crew/stop-members',
  'POST /api/sessions/:id/crew/proposals/:proposalId',
  'POST /api/sessions/:id/crew/members/:memberId/continue',
  'POST /api/sessions/:id/crew/members/:memberId/decision/:decisionId',
  'POST /api/sessions/:id/crew/members/:memberId/stop',
  'POST /api/sessions/:id/crew/members/:memberId/remove',
  'PUT /api/sessions/:id/crew/setup',

  // Stops, removes or takes back something, which must stay possible.
  'POST /api/sessions/:id/end',
  'POST /api/sessions/:id/discard',
  'DELETE /api/sessions/:id/rewind',
  'DELETE /api/sessions/:id/harness',
  'POST /api/sessions/:id/harness/steps/:index/decide-myself',
  'POST /api/sessions/:id/limit-wait/cancel',

  // The folder, a shell in it, the editor.
  'POST /api/sessions/:id/worktree/keep',
  'POST /api/sessions/:id/worktree/remove',
  'POST /api/sessions/:id/terminals',
  'POST /api/sessions/:id/ide/open-file',
];

let app: FastifyInstance;
const claude = vi.fn(() => { throw new Error('Claude was asked'); });

beforeAll(async () => {
  const claudeDir = makeTmpDir('session-routes');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  const dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  db.insert(sessions).values({ id: 'acme', projectDir: 'p', cwd: claudeDir, title: 't', source: 'web', lastAt: Date.now(), provider: 'acme' }).run();
  db.insert(settings).values({ key: 'fork_enabled', value: 'true' }).run();
  db.$client.close();
  app = await buildServer({
    claudeDir, dbPath, drivers: [fakeDriver('acme', ['helperQueries'])], queryFn: claude as any, titleQueryFn: claude as any,
  });
});
afterAll(() => app.close());

describe('the session routes', () => {
  // `HEAD` goes as its `GET`.
  const registered = () => [...routes].filter((r) => /^\S+ \/api\/sessions(\/|$)/.test(r) && !/^(HEAD|OPTIONS) /.test(r)).sort();
  const split = (route: string) => route.split(' ') as [string, string];

  it('each say what they need of the provider, or are listed as asking nothing', () => {
    expect(registered().filter((r) => !isGuarded(...split(r)) && !ASKS_NOTHING.includes(r))).toEqual([]);
  });

  it('are the ones listed: nothing stale, nothing in both lists', () => {
    expect([...Object.keys(NEEDS), ...ASKS_NOTHING].filter((r) => !routes.has(r))).toEqual([]);
    expect(ASKS_NOTHING.filter((r) => isGuarded(...split(r)))).toEqual([]);
  });
});

describe('a question of Orbital\'s own', () => {
  it('is not asked about a session whose provider has none, whatever let the request through', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/sessions/acme/fork', payload: { mode: 'handoff', summary: '' } });
    expect(res.statusCode).toBe(422);
    expect(claude).not.toHaveBeenCalled();
  });
});
