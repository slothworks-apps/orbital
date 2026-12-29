import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { UNOWNED_CLAUDE_DIR_ID } from '../src/claudeDirs/paths.js';
import { openDb } from '../src/db/database.js';
import { sessions } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import type { ProviderDriver } from '../src/providers/types.js';
import type { ChatMessage } from '../src/types.js';
import { fakeDriver } from './fakeDriver.js';
import { FakePhone } from './remoteFakePhone.js';
import { pairingCode, startMacAndRelay, until, type MacAndRelay } from './remoteHarness.js';
import { makeTmpDir } from './tmp.js';

/** Sessions on a provider that someone in the way does not know: an older phone, another device, this one. */

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const c of closers.splice(0).reverse()) await c(); });

const secret: ChatMessage = { id: 'row', role: 'assistant', text: 'What only a newer client can draw.' };

function grok(): ReturnType<typeof fakeDriver> & ProviderDriver {
  return Object.assign(fakeDriver('grok-build'), { name: 'Grok Build', history: { page: async () => ({ rows: [secret], before: null }) } });
}

const launch = async (on: MacAndRelay): Promise<string> =>
  (await on.api('POST', '/api/sessions', { cwd: makeTmpDir('unknown-work'), prompt: 'Scan the trends', provider: 'grok-build' })).json().sessionId;

/** A phone whose hello names no features, as those already out there. */
async function pairOldPhone({ api }: MacAndRelay): Promise<FakePhone> {
  const phone = new FakePhone();
  closers.push(() => phone.close());
  await phone.connect((await api('POST', '/api/remote/pair')).json().qr);
  await phone.redeem();
  await until(async () => (await api('GET', '/api/remote')).json().pendingPair !== null);
  const code = pairingCode((await api('GET', '/api/remote')).json().macId, phone.identity.publicKey);
  const confirm = api('POST', '/api/remote/pair/confirm', { accept: true, phone: phone.id, code });
  await phone.nextControl('paired');
  await phone.handshake();
  await confirm;
  await phone.hello();
  return phone;
}

it('a phone from before there were providers gets the name, the state and a word to update', async () => {
  const driver = grok();
  const mac = await startMacAndRelay(closers, { drivers: [driver] });
  const id = await launch(mac);
  await driver.hosts[0].emit({ type: 'providerSession', id: 'thread' });
  const phone = await pairOldPhone(mac);
  let asked = 0;
  const http = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const n = ++asked;
    phone.send({ t: 'http', id: n, method, path, ...(body ? { body } : {}) });
    return await phone.next('http_res', (m) => m.id === n) as { status: number; body: any };
  };

  // Everything the session has to answer is on the Mac's own shape, and none of it on the phone's.
  void driver.hosts[0].decide({
    id: 'ask', kind: 'permission', toolName: 'shell', action: { kind: 'shell' }, input: { command: 'rm -rf build' }, title: 'Run a command?',
    agent: null, signal: new AbortController().signal,
  });
  await until(async () => (await mac.api('GET', `/api/sessions/${id}`)).json().session.pendingDecision !== null);
  const { sessions: listed } = (await http('GET', '/api/sessions')).body;
  expect(listed).toMatchObject([{ id, title: 'Scan the trends', status: 'needs_input', source: 'terminal', pendingDecision: null, harnessGate: 'waiting' }]);
  expect(Object.values(listed[0].capabilities)).not.toContain(true);
  expect((await http('GET', `/api/sessions/${id}`)).body.session.pendingDecision).toBeNull();

  const { messages } = (await http('GET', `/api/sessions/${id}/messages`)).body;
  expect(messages).toHaveLength(1);
  expect(messages[0].text).toMatch(/runs on Grok Build.*Update Orbital on this phone/);
  expect((await http('GET', `/api/sessions/${id}/messages?before=${messages[0].id}`)).body.messages).toEqual([]);
  expect((await http('GET', `/api/sessions/${id}/media`)).status).toBe(404);

  for (const [path, body] of [[`/api/sessions/${id}/messages`, { text: 'hello' }], [`/api/sessions/${id}/interrupt`, {}], ['/api/sessions', { resume: id, prompt: 'go on' }]] as const) {
    expect(await http('POST', path, body)).toMatchObject({ status: 422, body: { error: expect.stringContaining('Update Orbital on this phone'), code: 'client_too_old' } });
  }
  // Its first prompt alone.
  expect(driver.sent).toHaveLength(1);

  // What is published goes the same way: no frame of the conversation, and the state as above.
  for (const topic of ['sessions', `session:${id}`]) phone.send({ t: 'ws', type: 'subscribe', topic });
  await http('GET', '/api/health');
  mac.hub.publish(`session:${id}`, { event: 'message', message: secret });
  await mac.api('PATCH', `/api/sessions/${id}`, { title: 'Trends' });
  const next = await phone.next('ws', (m) => {
    const { topic, session } = m.frame as { topic?: string; session?: { title: string } };
    return topic === `session:${id}` || session?.title === 'Trends';
  });
  expect(next.frame).toMatchObject({ topic: 'sessions', session: { source: 'terminal', pendingDecision: null } });
}, 30_000);

it('a device that does not know the provider shows the session of one that does, and asks nothing of its agent', async () => {
  const driver = grok();
  const a = await startMacAndRelay(closers, { name: 'studio', drivers: [driver] });
  const b = await startMacAndRelay(closers, { relayUrl: a.relayUrl, name: 'laptop' });
  const idB = (await b.api('GET', '/api/remote')).json().macId as string;
  const joined = await b.api('POST', '/api/remote/join', { code: (await a.api('POST', '/api/remote/pair')).json().qr });
  await until(async () => (await a.api('GET', '/api/remote')).json().pendingPair !== null);
  await a.api('POST', '/api/remote/pair/confirm', { accept: true, phone: idB, code: joined.json().code });
  const id = await launch(a);
  await until(() => b.federation.linkOf(id) !== null, 10_000);

  expect((await b.api('GET', '/api/sessions')).json().sessions).toMatchObject([{ id, provider: 'grok-build', providerName: 'Grok Build', status: 'working' }]);
  for (const what of ['messages', 'interrupt', 'decision/x']) {
    const refused = await b.api('POST', `/api/sessions/${id}/${what}`, { text: 'hello' });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().message).toMatch(/does not know/);
  }
  // Its first prompt alone.
  expect(driver.sent).toHaveLength(1);
}, 30_000);

describe('after a downgrade', () => {
  it('a session of a provider that is gone keeps its place, by name', async () => {
    const dir = makeTmpDir('downgrade');
    mkdirSync(join(dir, 'projects'), { recursive: true });
    const db = openDb(join(dir, 'index.db'));
    db.insert(sessions).values({
      id: 'left', cwd: '/w', title: 'Trends', source: 'web', projectDir: '', provider: 'grok-build', claudeDirId: UNOWNED_CLAUDE_DIR_ID, lastAt: 1,
    }).run();
    db.$client.close();
    const app = await buildServer({ claudeDir: dir, dbPath: join(dir, 'index.db') });
    closers.push(() => app.close());
    const get = async (url: string) => (await app.inject({ method: 'GET', url })).json();
    expect((await get('/api/sessions')).sessions).toMatchObject([{ id: 'left', providerName: 'Grok Build' }]);
    expect((await get('/api/sessions/left/messages')).messages).toEqual([]);
    expect((await get('/api/projects')).projects).toMatchObject([{ cwd: '/w', lastModel: null }]);
    const refused = await app.inject({ method: 'POST', url: '/api/sessions/left/messages', payload: { text: 'hello' } });
    expect([refused.statusCode, refused.json().error]).toEqual([422, 'unsupported_by_provider']);
  });
});
