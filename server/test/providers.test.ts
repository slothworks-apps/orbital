import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/index.js';
import { openDb } from '../src/db/database.js';
import { sessions, sessionStats, settings } from '../src/db/schema.js';
import { ProviderRefusal } from '../src/providers/registry.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import { controlTools } from '../src/runner/controlTools.js';
import { Runner } from '../src/runner/runner.js';
import { Hub } from '../src/api/hub.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir } from './tmp.js';

/**
 * Sessions of more than one provider (spec
 * 2026-12-29-more-than-one-ai-provider-design § 2c), against the whole server:
 * `acme` lacks several capabilities, `full` has all of them, and nothing here
 * has a driver for `later`, as after a downgrade.
 */

const NOW = Date.now();
const RUNS = { source: 'web', projectDir: 'p', lastAt: NOW, firstAt: NOW - 1000, messageCount: 1 } as const;

let app: FastifyInstance;
let dbPath: string;
let acme: ReturnType<typeof fakeDriver>;
let full: ReturnType<typeof fakeDriver>;
/** Every way into Claude: a session's process, and a question of Orbital's own. */
let claude: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const claudeDir = makeTmpDir('providers');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  db.insert(sessions).values(
    (['claude', 'acme', 'full', 'later'] as const).map((provider) => ({
      ...RUNS, id: provider, cwd: claudeDir, title: `on ${provider}`, provider,
      // A name Claude's price list would match, on every one of them.
      resolvedModel: 'claude-opus-5',
    })),
  ).run();
  db.insert(settings).values({ key: 'fork_enabled', value: 'true' }).run();
  db.$client.close();
  acme = fakeDriver('acme', ['setModel', 'contextReport', 'mcp', 'rewind', 'fork', 'compact', 'helperQueries', 'commands']);
  full = fakeDriver('full');
  claude = vi.fn(() => { throw new Error('Claude was asked'); });
  app = await buildServer({
    claudeDir, dbPath, apiToken: 't0ken', drivers: [acme, full], queryFn: claude as any, titleQueryFn: claude as any,
  });
});

afterEach(() => app.close());

const call = (method: string, url: string, payload?: unknown) =>
  app.inject(remoteInjectOptions({ method, url, payload }, 't0ken'));

function rowOf(id: string) {
  const db = openDb(dbPath);
  try {
    return db.select().from(sessions).where(eq(sessions.id, id)).get();
  } finally {
    db.$client.close();
  }
}

/** Each needs a capability `acme` lacks. The bodies are what the clients send. */
const LACKED: [string, string, string, unknown?][] = [
  ['Changing the model', 'POST', 'model', { model: 'opus' }],
  ['Compacting the context', 'POST', 'messages', { text: ' /compact keep the plan' }],
  ['The context report', 'GET', 'context-report'],
  ['Rewinding the conversation', 'POST', 'rewind', { messageId: 'm' }],
  ['Forking the session', 'POST', 'fork', { mode: 'fork' }],
  ['Handing the session off', 'POST', 'fork', { mode: 'handoff' }],
  ['Handing the session off', 'POST', 'fork', { mode: 'handoff', summary: ' \n' }],
  ['Feeling lucky', 'PATCH', 'harness', { options: { lucky: true } }],
  ['Naming the session from its contents', 'POST', 'retitle', {}],
  ['Narrating the walkthrough', 'POST', 'walkthrough/narrate', {}],
  ['Managing MCP servers', 'GET', 'mcp'],
  ['Managing MCP servers', 'POST', 'mcp/github/enabled', { enabled: false }],
];

describe('an operation the session\'s provider lacks', () => {
  it.each(LACKED)('%s is refused (%s %s), and not where the provider has it', async (operation, method, path, body) => {
    const refused = await call(method, `/api/sessions/acme/${path}`, body);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'unsupported_by_provider', message: expect.stringContaining(operation) });
    expect(claude).not.toHaveBeenCalled();

    const allowed = await call(method, `/api/sessions/full/${path}`, body);
    expect(allowed.body).not.toContain('unsupported_by_provider');
  });

  it('is refused to a HEAD, which runs the handler of the GET', async () => {
    expect((await call('HEAD', '/api/sessions/acme/context-report')).statusCode).toBe(409);
  });

  it('hands off with a summary of its own, which asks nobody for one', async () => {
    const res = await call('POST', '/api/sessions/acme/fork', { mode: 'handoff', summary: 'all of it' });
    expect(res.statusCode).toBe(200);
    expect(acme.starts).toHaveLength(1);
    expect(claude).not.toHaveBeenCalled();
  });

  it('is refused to a resume that opens with it', async () => {
    const resume = (id: string, prompt: string) =>
      call('POST', '/api/sessions', { cwd: '/', resume: id, prompt, permissionMode: 'plan' });
    const refused = await resume('acme', '/compact');
    expect(refused.statusCode).toBe(409);
    expect(refused.json().message).toContain('Compacting the context');
    expect(acme.starts).toEqual([]);
    expect((await resume('acme', 'go on')).statusCode).toBe(201);
    expect((await resume('full', '/compact')).statusCode).toBe(201);
  });

  it('cannot be asked for by a launch: a fork and a rewind have routes of their own', async () => {
    const res = await call('POST', '/api/sessions', {
      cwd: '/', resume: 'full', prompt: 'go on', permissionMode: 'plan', forkSession: true, resumeSessionAt: 'u1',
    });
    expect(res.statusCode).toBe(201);
    expect(full.starts).toMatchObject([{ sessionId: 'full', resume: 'full', fork: false }]);
    expect(full.starts[0].rewind).toBeUndefined();
  });

  it('is refused to a harness drafted from the session', async () => {
    const res = await call('POST', '/api/harness/templates/draft', { sessionId: 'acme' });
    expect(res.json()).toMatchObject({ error: 'unsupported_by_provider', message: expect.stringContaining('Drafting a harness') });
    expect(claude).not.toHaveBeenCalled();
  });

  it('leaves a harness free to pause and to turn things off', async () => {
    for (const body of [{ paused: true }, { options: { lucky: false } }]) {
      expect((await call('PATCH', '/api/sessions/later/harness', body)).body).not.toContain('unsupported_by_provider');
    }
    const resumed = await call('PATCH', '/api/sessions/later/harness', { paused: false });
    expect(resumed.json()).toMatchObject({ error: 'unsupported_by_provider', message: expect.stringContaining('harness') });
    expect((await call('PATCH', '/api/sessions/acme/harness', { paused: false })).body).not.toContain('unsupported_by_provider');
  });

  it('is refused through a session\'s own tools too, in words the agent reads', async () => {
    const [, , act] = controlTools('claude', async (r) => {
      const res = await app.inject(remoteInjectOptions(r, 't0ken'));
      return { statusCode: res.statusCode, body: res.body };
    }).map((t) => (args: any) => t.handler(args, undefined));
    const result = await act({ operation: 'fork_session', params: { id: 'acme' } });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('Forking the session is not available');
  });

  it('leaves what the provider has, and what is Orbital\'s own, alone', async () => {
    expect((await call('POST', '/api/sessions/acme/messages', { text: 'about /compact' })).statusCode).toBeLessThan(300);
    expect(acme.starts).toMatchObject([{ sessionId: 'acme', resume: 'acme' }]);
    expect((await call('PUT', '/api/sessions/acme/pinned', { pinned: true })).statusCode).toBeLessThan(300);
  });

  it('is left out of the slash commands', async () => {
    const names = async (id: string) =>
      (await call('GET', `/api/commands?session=${id}`)).json().commands.map((c: { name: string }) => c.name);
    expect(await names('full')).toEqual(expect.arrayContaining(['rewind', 'mcp']));
    const left = await names('acme');
    expect(left).not.toContain('rewind');
    expect(left).not.toContain('mcp');
  });
});

describe('a session whose provider this Orbital does not know', () => {
  it('is listed and read', async () => {
    const { session } = (await call('GET', '/api/sessions/later')).json();
    expect(session).toMatchObject({ id: 'later', provider: 'later', title: 'on later' });
    expect(new Set(Object.values(session.capabilities))).toEqual(new Set([false]));
    expect((await call('GET', '/api/sessions/later/messages')).statusCode).toBe(200);
  });

  it.each([
    ['messages', { text: 'go on' }],
    ['permission-mode', { mode: 'plan' }],
    ['interrupt', {}],
    ['clear', { startNew: true }],
    ['move', { cwd: '/elsewhere' }],
  ])('refuses %s, and starts nothing', async (path, body) => {
    const res = await call('POST', `/api/sessions/later/${path}`, body);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('unsupported_by_provider');
    expect(claude).not.toHaveBeenCalled();
    expect(rowOf('later')?.endedAt).toBeNull();
  });

  it('is not started by the Runner either, which keeps nothing of it', async () => {
    const queryFn = vi.fn();
    const runner = new Runner({ hub: new Hub(), queryFn: queryFn as any });
    await expect(runner.start({ cwd: '/p', prompt: 'go', permissionMode: 'plan', provider: 'later' })).rejects.toThrow(ProviderRefusal);
    expect(queryFn).not.toHaveBeenCalled();
    expect(runner.active()).toEqual([]);
  });
});

describe('a session started from another one', () => {
  it('stays on its provider after a Clear', async () => {
    const res = await call('POST', '/api/sessions/acme/clear', { startNew: true });
    const { sessionId } = res.json();
    expect(rowOf(sessionId)?.provider).toBe('acme');
    expect(acme.starts).toMatchObject([{ sessionId }]);
    expect(claude).not.toHaveBeenCalled();
  });

  it('stays on its provider after a fork', async () => {
    const res = await call('POST', '/api/sessions/full/fork', { mode: 'fork' });
    const { sessionId } = res.json();
    expect(rowOf(sessionId)?.provider).toBe('full');
    expect(full.starts).toMatchObject([{ sessionId, resume: 'full', fork: true }]);
    expect(claude).not.toHaveBeenCalled();
  });
});

describe('the cost of a provider without a known price', () => {
  const usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };

  function store(...ids: string[]) {
    const db = openDb(dbPath);
    for (const sessionId of ids) db.insert(sessionStats).values({ sessionId, ...usage }).onConflictDoUpdate({ target: sessionStats.sessionId, set: usage }).run();
    db.$client.close();
  }
  const totals = async () => (await call('GET', '/api/stats/overview?window=all')).json().totals;

  it('is unknown whatever the model is called, and marks the total it is missing from', async () => {
    store('claude');
    const alone = await totals();
    expect(alone.costTotal).toBeGreaterThan(0);
    expect(alone.costPartial).toBe(false);
    store('acme');
    expect(await totals()).toMatchObject({
      costTotal: alone.costTotal, costPerSession: alone.costPerSession, costPartial: true, sessionCount: 2,
    });
    expect((await call('GET', '/api/stats/sessions/acme')).json().cost).toMatchObject({ known: false, total: 0 });
    expect((await call('GET', '/api/stats/sessions/claude')).json().cost).toMatchObject({ known: true, total: alone.costTotal });
  });
});
