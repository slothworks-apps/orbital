import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../src/index.js';
import { openDb } from '../src/db/database.js';
import { sessions, settings } from '../src/db/schema.js';
import { childMode } from '../src/providers/modes.js';
import { CODEX_MODES } from '../src/providers/codex/modes.js';
import { CLAUDE_MODES } from '../src/providers/claude/modes.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir } from './tmp.js';

/** Permission modes as each provider's own words (adr a-permission-mode-is-the-providers-own-word), against the whole server. */

let app: FastifyInstance;
let dbPath: string;
let claude: ReturnType<typeof vi.fn>;
let acme: ReturnType<typeof fakeDriver>;

beforeEach(async () => {
  const claudeDir = makeTmpDir('modes');
  mkdirSync(join(claudeDir, 'projects'));
  dbPath = join(claudeDir, 'index.db');
  const row = { projectDir: 'p', cwd: claudeDir, title: 't', lastAt: Date.now(), source: 'web' as const };
  const db = openDb(dbPath);
  db.insert(sessions).values([
    { ...row, id: 'known', permissionMode: 'auto' },
    { ...row, id: 'none', permissionMode: null },
    { ...row, id: 'unknown', permissionMode: 'yolo' },
    { ...row, id: 'cli-default', permissionMode: 'default' },
    { ...row, id: 'cli-dont-ask', permissionMode: 'dontAsk' },
    { ...row, id: 'theirs', permissionMode: 'look', provider: 'acme' },
    { ...row, id: 'theirs-none', permissionMode: null, provider: 'acme' },
    { ...row, id: 'theirs-claudes', permissionMode: 'bypassPermissions', provider: 'acme' },
  ]).run();
  db.insert(settings).values({ key: 'default_permission_mode', value: 'bypassPermissions' }).onConflictDoUpdate({ target: settings.key, set: { value: 'bypassPermissions' } }).run();
  db.$client.close();
  claude = vi.fn(() => (async function* () { await new Promise(() => {}); })());
  acme = fakeDriver('acme');
  app = await buildServer({ claudeDir, dbPath, drivers: [acme], queryFn: claude as any, titleQueryFn: claude as any });
});

afterEach(() => app.close());

const post = (id: string, path: string, payload: unknown) =>
  app.inject({ method: 'POST', url: `/api/sessions/${id}/${path}`, payload: payload as object });

function storedMode(id: string) {
  const db = openDb(dbPath);
  try {
    return db.select().from(sessions).where(eq(sessions.id, id)).get()?.permissionMode;
  } finally {
    db.$client.close();
  }
}

describe('the mode a stored word starts a session in', () => {
  it.each([
    ['known', 'auto'],
    // No mode recorded: the user's default, as always.
    ['none', 'bypassPermissions'],
    ['unknown', 'plan'],
    // The CLI's own, which Orbital does not offer.
    ['cli-default', 'default'],
    ['cli-dont-ask', 'dontAsk'],
  ])('Claude\'s: %s → %s', async (id, mode) => {
    expect((await post(id, 'messages', { text: 'go on' })).statusCode).toBeLessThan(300);
    expect(claude.mock.calls[0][0].options.permissionMode).toBe(mode);
    if (id !== 'none') expect(storedMode(id)).toBe(mode);
  });

  it.each([
    ['theirs', 'look'],
    // The user's default is a mode of Claude's, not of this provider's.
    ['theirs-none', 'auto'],
    ['theirs-claudes', 'look'],
  ])('another provider\'s: %s → %s', async (id, mode) => {
    expect((await post(id, 'messages', { text: 'go on' })).statusCode).toBeLessThan(300);
    expect(acme.starts).toMatchObject([{ sessionId: id, permissionMode: mode }]);
  });

  it('is what a Clear carries into the new session, and its row', async () => {
    const { sessionId } = (await post('unknown', 'clear', { startNew: true })).json();
    expect(storedMode(sessionId)).toBe('plan');
  });
});

it('a launch in a mode the provider does not have starts in the most careful one, and says so on the row', async () => {
  const { sessionId } = (await app.inject({
    method: 'POST', url: '/api/sessions', payload: { cwd: '/', prompt: 'go', permissionMode: 'full-access' },
  })).json();
  expect(claude.mock.calls[0][0].options.permissionMode).toBe('plan');
  expect(storedMode(sessionId)).toBe('plan');
});

it('a session spawned on another provider starts in that one\'s usual mode, also where both have the word', async () => {
  await post('theirs', 'permission-mode', { mode: 'auto' });
  await post('theirs', 'messages', { text: 'go on' });
  await acme.starts[0].tools.spawn!('theirs', { prompt: 'help', profile: 'Personal' });
  expect(claude.mock.calls[0][0].options.permissionMode).toBe('acceptEdits');
  await acme.starts[0].tools.spawn!('theirs', { prompt: 'help' });
  expect(acme.starts[1].permissionMode).toBe('auto');
});

it('a child on another provider may never do more than its parent', () => {
  const codex = CODEX_MODES;
  expect(['plan', 'default', 'dontAsk', 'acceptEdits', 'bypassPermissions', 'a word of a newer one'].map((mode) => childMode(CLAUDE_MODES, mode, codex)))
    .toEqual(['plan', 'plan', 'plan', ':workspace', ':workspace', 'plan']);
  expect(['plan', ':read-only', ':workspace', ':danger-full-access'].map((mode) => childMode(codex, mode, CLAUDE_MODES)))
    .toEqual(['plan', 'plan', 'acceptEdits', 'acceptEdits']);
  expect(childMode(null, ':workspace', codex)).toBe('plan');
});

it('a session switches only between its own provider\'s modes', async () => {
  expect((await post('theirs', 'permission-mode', { mode: 'auto' })).statusCode).toBe(200);
  expect(storedMode('theirs')).toBe('auto');
  for (const mode of ['plan', 'bypassPermissions']) {
    expect((await post('theirs', 'permission-mode', { mode })).statusCode).toBe(400);
  }
  expect((await post('known', 'permission-mode', { mode: 'look' })).statusCode).toBe(400);
});

it('GET /api/providers lists each provider\'s modes', async () => {
  const { providers } = (await app.inject({ method: 'GET', url: '/api/providers' })).json();
  expect(providers.map((p: any) => [p.id, p.modes.default, p.modes.mostCareful])).toEqual([
    ['claude', 'acceptEdits', 'plan'], ['codex', ':workspace', 'plan'], ['acme', 'auto', 'look'],
  ]);
  expect(providers[0].modes).toEqual({ list: CLAUDE_MODES.list, default: 'acceptEdits', mostCareful: 'plan' });
});
