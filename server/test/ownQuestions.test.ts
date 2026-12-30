import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { openDb } from '../src/db/database.js';
import { sessions, settings } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import type { HelperQuery } from '../src/providers/types.js';
import { remoteInjectOptions } from '../src/remote/inject.js';
import type { ChatMessage } from '../src/types.js';
import { fakeDriver } from './fakeDriver.js';
import { makeTmpDir } from './tmp.js';

/** Orbital's own questions about a session of another provider: that provider hears them, and Claude never does. */

const SECRET = 'the secret of the other provider';
const SAID: ChatMessage[] = [
  { id: 'a', role: 'user', text: SECRET, uuid: 'a', timestamp: '2026-01-01T00:00:00.000Z' },
  { id: 'e', role: 'tool_use', toolName: 'Edit', toolInput: { file_path: 'a', old_string: 'x', new_string: 'y' }, toolUseId: 'e', timestamp: '2026-01-01T00:00:00.500Z' },
  { id: 'r', role: 'tool_result', text: 'ok', toolUseId: 'e', timestamp: '2026-01-01T00:00:00.700Z' },
  { id: 'b', role: 'assistant', text: 'Done.', uuid: 'b', timestamp: '2026-01-01T00:00:01.000Z' },
];

let app: FastifyInstance;
let dbPath: string;
let asked: HelperQuery[];
let answer: string;
let claude: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  const claudeDir = makeTmpDir('own-questions');
  mkdirSync(join(claudeDir, 'projects'), { recursive: true });
  dbPath = join(claudeDir, 'index.db');
  const db = openDb(dbPath);
  const row = { projectDir: '', cwd: claudeDir, source: 'web', lastAt: Date.now(), model: 'their-model', title: 'old' } as const;
  db.insert(sessions).values([
    { ...row, id: 'theirs', provider: 'other', providerSessionId: 'thread' },
    { ...row, id: 'mute', provider: 'mute', providerSessionId: 'thread' },
  ]).run();
  db.insert(settings).values([{ key: 'fork_enabled', value: 'true' }]).run();
  db.$client.close();
  asked = [];
  answer = 'A new name';
  claude = vi.fn(() => { throw new Error('Claude was asked'); });
  const history = { page: async () => ({ rows: SAID, before: null }) };
  app = await buildServer({
    claudeDir, dbPath, apiToken: 't0ken', queryFn: claude as any, titleQueryFn: claude as any, narrateQueryFn: claude as any,
    drivers: [
      Object.assign(fakeDriver('other'), {
        history, helperQuery: async (query: HelperQuery) => { asked.push(query); return { ok: true as const, text: answer }; },
      }),
      // Says that it answers them, and has no way to.
      Object.assign(fakeDriver('mute'), { history }),
    ],
  });
});
afterEach(() => app.close());

const post = async (url: string, payload: unknown = {}) => {
  const res = await app.inject(remoteInjectOptions({ method: 'POST', url, payload }, 't0ken'));
  return { status: res.statusCode, body: res.json() };
};

it('asks the session\'s own provider for its name, its handoff, its story and a harness drafted from it', async () => {
  expect((await post('/api/sessions/theirs/retitle')).body).toMatchObject({ title: 'A new name' });
  expect((await post('/api/sessions/theirs/walkthrough/narrate')).status).toBeLessThan(300);
  await vi.waitFor(() => expect(asked).toHaveLength(2));
  // Claude's model names mean nothing to it.
  await post('/api/harness/templates/draft', { sessionId: 'theirs', model: 'opus' });
  expect((await post('/api/sessions/theirs/fork', { mode: 'handoff' })).status).toBe(200);
  const [name, story, ...drafts] = asked;
  const handoff = drafts.pop()!;
  expect(name).toMatchObject({ small: true, prompt: expect.stringContaining(SECRET) });
  expect(story.prompt).toContain(SECRET);
  expect(drafts[0].prompt).toContain(SECRET);
  for (const query of [name, story, ...drafts]) expect([query.model, query.copyOf]).toEqual([undefined, undefined]);
  expect(handoff).toMatchObject({ copyOf: 'thread', model: 'their-model' });
  expect(claude).not.toHaveBeenCalled();
});

it('leaves the question unasked where the provider has no way to answer', async () => {
  expect((await post('/api/sessions/mute/retitle')).status).toBeGreaterThanOrEqual(400);
  await post('/api/sessions/mute/fork', { mode: 'handoff' });
  await post('/api/sessions/mute/walkthrough/narrate');
  await post('/api/harness/templates/draft', { sessionId: 'mute' });
  expect(claude).not.toHaveBeenCalled();
  const db = openDb(dbPath);
  expect(db.select().from(sessions).where(eq(sessions.id, 'mute')).get()?.title).toBe('old');
  db.$client.close();
});
