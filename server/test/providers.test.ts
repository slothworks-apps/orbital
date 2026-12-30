import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/index.js';
import { openDb } from '../src/db/database.js';
import { claudeDirs, sessions, sessionStats, settings } from '../src/db/schema.js';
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
/** A directory of `acme`'s, beside Claude's. */
const ACMES_DIR = 2;
const RUNS = { source: 'web', projectDir: 'p', lastAt: NOW, firstAt: NOW - 1000, messageCount: 1 } as const;

let app: FastifyInstance;
let dbPath: string;
let claudeDir: string;
let acme: ReturnType<typeof fakeDriver>;
let full: ReturnType<typeof fakeDriver>;
/** Every way into Claude: a session's process, and a question of Orbital's own. */
let claude: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  claudeDir = makeTmpDir('providers');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  mkdirSync(join(claudeDir, 'sessions'), { recursive: true });
  dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  db.insert(sessions).values(
    (['claude', 'acme', 'full', 'stays', 'later'] as const).map((provider) => ({
      ...RUNS, id: provider, cwd: claudeDir, title: `on ${provider}`, provider,
      // A name Claude's price list would match, on every one of them.
      resolvedModel: 'claude-opus-5',
    })),
  ).run();
  db.insert(claudeDirs).values([
    { id: 1, name: 'Personal', path: claudeDir, createdAt: NOW },
    { id: ACMES_DIR, name: 'Acme', path: makeTmpDir('acme'), createdAt: NOW, provider: 'acme' },
  ]).run();
  db.insert(settings).values([{ key: 'fork_enabled', value: 'true' }, { key: 'harness_enabled', value: 'true' }]).run();
  db.$client.close();
  acme = fakeDriver('acme', ['setModel', 'contextReport', 'mcp', 'mcpConfig', 'rewind', 'fork', 'compact', 'helperQueries', 'commands']);
  full = fakeDriver('full');
  claude = vi.fn(() => { throw new Error('Claude was asked'); });
  app = await buildServer({
    claudeDir, dbPath, apiToken: 't0ken', drivers: [acme, full, fakeDriver('stays', ['forkElsewhere'])], queryFn: claude as any, titleQueryFn: claude as any,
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
  // Orbital would write them into Claude's configuration, whoever's session it is.
  ['Changing which MCP servers there are', 'POST', 'mcp', { name: 'github' }],
  ['Changing which MCP servers there are', 'PUT', 'mcp/github', {}],
  ['Changing which MCP servers there are', 'DELETE', 'mcp/github'],
];

describe('an operation the session\'s provider lacks', () => {
  it.each(LACKED)('%s is refused (%s %s), and not where the provider has it', async (operation, method, path, body) => {
    const refused = await call(method, `/api/sessions/acme/${path}`, body);
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toEqual({ error: 'unsupported_by_provider', message: expect.stringContaining(operation) });
    expect(claude).not.toHaveBeenCalled();

    const allowed = await call(method, `/api/sessions/full/${path}`, body);
    expect(allowed.body).not.toContain('unsupported_by_provider');
  });

  it('is a fork onto another device, where the provider only forks here', async () => {
    const res = await call('POST', '/api/sessions/stays/fork', { mode: 'fork', to: 'studio' });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toEqual({ error: 'unsupported_by_provider', message: expect.stringMatching(/^Forking the session to another device .*hand it off\.$/) });
    expect((await call('POST', '/api/sessions/stays/fork', { mode: 'fork' })).statusCode).toBe(200);
  });

  it('is refused to a HEAD, which runs the handler of the GET', async () => {
    expect((await call('HEAD', '/api/sessions/acme/context-report')).statusCode).toBe(422);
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
    expect(refused.statusCode).toBe(422);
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

  it('is refused to a harness with Feeling lucky, however it gets there, and nothing is attached', async () => {
    const template = async (name: string, lucky: boolean) => (await call('POST', '/api/harness/templates', {
      name, description: '', tags: [], inputs: [], options: { lucky },
      steps: [{ id: 'a', title: 'A', instructions: 'Do A.', doneWhen: 'A is done.', mode: 'gate' }],
    })).json().id;
    const [plain, lucky] = [await template('Plain', false), await template('Lucky', true)];
    const refused = { error: 'unsupported_by_provider', message: expect.stringContaining('Feeling lucky') };

    for (const body of [{ templateId: lucky }, { templateId: plain, lucky: true }]) {
      const attach = await call('POST', '/api/sessions/acme/harness', body);
      expect([attach.statusCode, attach.json()]).toEqual([422, refused]);
      const launch = await call('POST', '/api/sessions', { cwd: claudeDir, permissionMode: 'plan', claudeDirId: ACMES_DIR, harness: body });
      expect([launch.statusCode, launch.json()]).toEqual([422, refused]);
    }
    expect((await call('GET', '/api/sessions/acme/harness')).json()).toMatchObject({ harness: null, events: [] });
    expect(acme.starts).toEqual([]);

    const elsewhere = await call('POST', '/api/sessions/full/harness', { templateId: lucky });
    expect(elsewhere.json().harness.options.lucky).toBe(true);
    const carried = await call('POST', '/api/sessions/acme/harness/carry', { fromSessionId: 'full' });
    expect([carried.statusCode, carried.json()]).toEqual([422, refused]);
    expect((await call('GET', '/api/sessions/full/harness')).json().harness).not.toBeNull();

    const off = await call('POST', '/api/sessions/acme/harness', { templateId: lucky, lucky: false });
    expect(off.statusCode).toBe(201);
    expect(off.json().harness.options.lucky).toBe(false);
  });

  it('is not asked for by a harness as it goes on: no watcher, and no error for it', async () => {
    const { id } = (await call('POST', '/api/harness/templates', {
      name: 'Plain', description: '', tags: [], inputs: [],
      steps: [{ id: 'a', title: 'A', instructions: 'Do A.', doneWhen: 'A is done.', mode: 'auto' }],
    })).json();
    expect((await call('POST', '/api/sessions/acme/harness', { templateId: id })).statusCode).toBe(201);
    const before = (await call('GET', '/api/errors')).body;
    await acme.hosts[0].emit({ type: 'turnEnded', error: null, loginLost: false });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await call('GET', '/api/errors')).body).toBe(before);
    expect((await call('GET', '/api/sessions/acme/harness')).json().events.map((e: { kind: string }) => e.kind)).not.toContain('watcher_stop');
    expect(claude).not.toHaveBeenCalled();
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
    expect(res.statusCode).toBe(422);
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

describe('what is Claude\'s own', () => {
  /** The directory each call to Claude ran under. */
  const ranUnder = () => claude.mock.calls.map(([{ options }]) => options.env?.CLAUDE_CONFIG_DIR);

  it('limits: another provider\'s session reads no Claude plan, and waits only for a reset of its own', async () => {
    for (const [id, driver] of [['acme', acme], ['full', full]] as const) {
      await call('POST', `/api/sessions/${id}/messages`, { text: 'go on' });
      const limited = async (resetsAt: number | null) => {
        await driver.hosts[0].emit({ type: 'limit', rejected: { resetsAt, rateLimitType: 'five_hour' }, usage: null });
        await driver.hosts[0].emit({ type: 'turnEnded', error: 'rate_limit', loginLost: false });
        return (await call('GET', `/api/sessions/${id}`)).json().session.limitWait ?? null;
      };
      expect(await limited(null)).toBeNull();
      const resetsAt = NOW + 3_600_000;
      expect(await limited(resetsAt)).toMatchObject({ resetsAt: new Date(resetsAt).toISOString() });
    }
    expect(claude).not.toHaveBeenCalled();
  });

  it('a question about no session runs under Claude\'s directory, also when the default is another provider\'s', async () => {
    await call('PATCH', '/api/settings', { default_claude_dir: String(ACMES_DIR) });
    await call('POST', '/api/harness/templates/draft', { description: 'a release' });
    expect(ranUnder()).toEqual([claudeDir]);
  });

  it('slash commands: another provider\'s directory lists none of Claude\'s, nor changes what is remembered of them', async () => {
    const commandsDir = join(claudeDir, 'commands');
    mkdirSync(commandsDir);
    writeFileSync(join(commandsDir, 'mine.md'), 'Do it.');
    const remembered = JSON.stringify([{ name: 'usage', description: '', source: 'built-in' }]);
    const db = openDb(dbPath);
    db.insert(settings).values({ key: 'cli_built_in_commands', value: remembered }).run();
    const names = async (query: string) =>
      (await call('GET', `/api/commands?${query}`)).json().commands.map((c: { name: string }) => c.name);

    expect(await names(`cwd=${claudeDir}`)).toEqual(['mine', 'usage']);
    expect(await names(`cwd=${claudeDir}&claudeDir=${ACMES_DIR}`)).toEqual([]);
    expect(await names('session=full')).toEqual(['mcp', 'rewind']);
    expect((await call('GET', '/api/commands/content?session=full&name=mine')).statusCode).toBe(404);
    expect((await call('GET', '/api/commands/content?session=claude&name=mine')).statusCode).toBe(200);

    vi.spyOn(Runner.prototype, 'commands').mockResolvedValue([{ name: 'theirs', description: '' }] as never);
    expect(await names('session=full')).toEqual(['mcp', 'rewind', 'theirs']);
    expect(db.select().from(settings).where(eq(settings.key, 'cli_built_in_commands')).get()?.value).toBe(remembered);
    vi.restoreAllMocks();
    db.$client.close();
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

  it('is what its driver counted, an estimate or a part of it as that, by provider and by the filter', async () => {
    store('claude', 'full');
    const db = openDb(dbPath);
    const taken = { main: 2, subagents: 1, estimated: 3, priced: 2, unpriced: 1 };
    db.update(sessionStats).set({ takenCost: taken }).where(eq(sessionStats.sessionId, 'full')).run();
    db.$client.close();
    const overview = async (query = '') => (await call('GET', `/api/stats/overview?window=all${query}`)).json();
    const all = await overview();
    const claude = all.byProvider.find((it: { provider: string }) => it.provider === 'claude');
    expect(claude).toMatchObject({ name: 'Claude', sessionCount: 1, tokens: 2_000_000, costEstimated: 0, unpricedSessions: 0 });
    expect(all.byProvider.find((it: { provider: string }) => it.provider === 'full')).toMatchObject({ cost: 3, costEstimated: 3, unpricedSessions: 1 });
    expect(all.totals).toMatchObject({ costTotal: claude.cost + 3, costEstimated: 3, costPartial: true, unpricedSessions: 1 });
    const one = await overview('&provider=full');
    expect(one).toMatchObject({ filters: { provider: 'full' }, sessionCount: 1, totals: { costTotal: 3 }, byProvider: all.byProvider });
    expect((await call('GET', '/api/stats/sessions/full')).json().cost)
      .toMatchObject({ known: true, mainTotal: 2, subagentTotal: 1, total: 3, estimated: true, partial: true, split: false });
    // Nothing priced is not zero.
    store('acme');
    expect((await overview()).byProvider.find((it: { provider: string }) => it.provider === 'acme')).toMatchObject({ cost: null, unpricedSessions: 1 });
  });
});
