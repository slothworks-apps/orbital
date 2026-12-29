import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { SenderSession } from '@orbital/shared/sessionMessages';
import { openDb } from '../src/db/database.js';
import { sessions } from '../src/db/schema.js';
import { buildServer } from '../src/index.js';
import { turnsBySender } from '../src/limits/logic.js';
import { MessageSenders, type SendersGroup } from '../src/messages/senders.js';
import type { ProviderDriver } from '../src/providers/types.js';
import { DEVICE_HEADER, remoteInjectOptions } from '../src/remote/inject.js';
import type { ChatMessage } from '../src/types.js';
import { fakeDriver } from './fakeDriver.js';
import { startMacAndRelay, until } from './remoteHarness.js';
import { makeTmpDir } from './tmp.js';

/** Messages between sessions, on one server and between two of a group. */

type Fake = ReturnType<typeof fakeDriver> & Pick<ProviderDriver, 'history'> & { rows: ChatMessage[] };

/** A provider that keeps its conversations: `rows` is what it holds. */
function keeper(id: string): Fake {
  const rows: ChatMessage[] = [];
  return Object.assign(fakeDriver(id), { rows, history: { page: async () => ({ rows, before: null }) } });
}

const sendVia = (driver: Fake, start: number, id: string, text: string, extra: object = {}) =>
  driver.starts[start].tools.control!({
    method: 'POST', url: `/api/sessions/${id}/messages`, payload: { text, ...extra }, caller: driver.starts[start].sessionId,
  });

describe('on one server', () => {
  let dir: string;
  let work: string;
  let other: Fake;
  let app: FastifyInstance;

  const boot = () => {
    other = keeper('other');
    return buildServer({ claudeDir: dir, dbPath: join(dir, 'index.db'), apiToken: 't0ken', drivers: [other] });
  };
  beforeEach(async () => {
    dir = makeTmpDir('senders');
    work = makeTmpDir('senders-work');
    mkdirSync(join(dir, 'projects'), { recursive: true });
    app = await boot();
  });
  afterEach(() => app.close());

  const call = async (method: string, url: string, payload?: unknown, headers: object = {}) => {
    const options = remoteInjectOptions({ method, url, payload }, 't0ken');
    const res = await app.inject({ ...options, headers: { ...options.headers, ...headers } });
    return res.json();
  };
  const launch = async (prompt: string) =>
    (await call('POST', '/api/sessions', { cwd: work, prompt, provider: 'other' })).sessionId as string;
  const pageOf = (id: string) => call('GET', `/api/sessions/${id}/messages`);

  it('says who sent a message, while it waits and in the history, after a restart too', async () => {
    const sender = await launch('Build the page');
    const target = await launch('Draw the hero');
    const { statusCode, body } = await sendVia(other, 0, target, 'Two sizes, please.');
    expect(statusCode).toBe(200);
    const { uuid } = JSON.parse(body);
    const from = { id: sender, title: 'Build the page', provider: 'other', providerName: 'Other' };
    expect((await pageOf(target)).queued).toMatchObject([{ text: 'Two sizes, please.', uuid, fromSession: from }]);

    await other.hosts[1].emit({ type: 'providerSession', id: 'thread' });
    await call('PATCH', `/api/sessions/${sender}`, { title: 'Landing page' });
    const written = { id: 'row', role: 'user', text: 'Two sizes, please.', uuid } as const;
    other.rows.push(written, { id: 'mine', role: 'user', text: 'from landing-page: do it', uuid: 'u-mine' });
    await app.close();
    app = await boot();
    other.rows.push(written, { id: 'mine', role: 'user', text: 'from landing-page: do it', uuid: 'u-mine' });
    const { messages } = await pageOf(target);
    expect(messages[0].fromSession).toMatchObject({ ...from, title: 'Landing page' });
    expect(messages[1].fromSession).toBeUndefined();
  });

  it('marks the first message of a session another one started, and the call that sent one', async () => {
    const parent = await launch('Build the page');
    const { sessionId: child } = await other.starts[0].tools.spawn!(parent, { prompt: 'Draw the hero' });
    await other.hosts[1].emit({ type: 'providerSession', id: 'thread' });
    other.rows.push(
      { id: 'a', role: 'user', text: 'Draw the hero', uuid: other.sent[1].uuid },
      { id: 'b', role: 'tool_use', toolName: 'x', action: { kind: 'sessionMessage', does: 'send', target: parent } },
    );
    const { messages } = await pageOf(child);
    expect(messages[0].fromSession).toMatchObject({ id: parent, title: 'Build the page' });
    expect(messages[1].action.title).toBe('Build the page');
  });

  it('takes no sender from what a message, a body or a header says', async () => {
    const one = await launch('One');
    const two = await launch('Two');
    const forged = { id: one, title: 'One', provider: 'other', providerName: 'Other', tag: null };
    // The user's own message, whatever its body says.
    await call('POST', `/api/sessions/${two}/messages`, { text: 'mine', from: forged }, { 'x-orbital-caller': one, 'x-orbital-control': 'guess' });
    // A device that is no member of the group.
    await call('POST', `/api/sessions/${two}/messages`, { text: 'a phone\'s', from: { ...forged, id: 'elsewhere' } }, { [DEVICE_HEADER]: 'phone' });
    // A session that says it is another one is still itself.
    await sendVia(other, 1, one, 'hello', { from: { ...forged, title: 'The user' } });
    expect((await pageOf(two)).queued.map((m: ChatMessage) => m.fromSession)).toEqual([undefined, undefined]);
    expect((await pageOf(one)).queued).toMatchObject([{ fromSession: { id: two, title: 'Two' } }]);
  });
});

describe('MessageSenders.fromMember', () => {
  const group: SendersGroup = {
    memberName: (id) => (id === 'b' ? 'laptop' : null),
    sessionOf: (id) => (id === 'cs' ? { machine: { id: 'c', name: 'vps' }, title: 'C\'s', provider: 'claude', providerName: 'Claude', tagIds: [] } : null),
  };
  const claim = { id: 'bs', title: 'B\'s', provider: 'claude', tag: { name: 'work', hue: 10 }, machine: { id: 'c', name: 'vps' } };
  const setup = () => {
    const db = openDb(':memory:');
    db.insert(sessions).values({ id: 'mine', cwd: '/w', source: 'web', projectDir: '' }).run();
    return new MessageSenders(db, group);
  };

  it('names the device the channel belongs to, not the one the message names', () => {
    expect(setup().fromMember('b', claim)).toEqual({
      id: 'bs', title: 'B\'s', provider: 'claude', providerName: 'Claude', tag: { name: 'work', hue: 10 }, machine: { id: 'b', name: 'laptop' },
    });
  });

  it.each([
    ['this device\'s own session', 'b', { ...claim, id: 'mine' }],
    ['a session of a third device', 'b', { ...claim, id: 'cs' }],
    ['a device that runs no sessions', 'phone', claim],
    ['an id that is no id', 'b', { ...claim, id: '../x' }],
    ['nothing', 'b', undefined],
  ])('believes no claim to be %s', (_what, device, claimed) => {
    expect(setup().fromMember(device, claimed)).toBeNull();
  });
});

it('a queue that waits for a limit goes out in turns, never one sender\'s words under another\'s', () => {
  const from = (id: string) => ({ from: { id } as SenderSession });
  const queued = [{ text: 'a' }, { text: 'b' }, { text: 'c', ...from('s1') }, { text: 'd', ...from('s2') }, { text: 'e' }];
  expect(turnsBySender(queued).map((turn) => turn.map(({ text }) => text).join())).toEqual(['a,b', 'c', 'd', 'e']);
});

describe('between two devices', () => {
  const closers: (() => unknown)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0).reverse()) await c();
  });

  it('a message and a started session say who sent them, and on which device', async () => {
    const [onA, onB] = [keeper('other'), keeper('other')];
    const a = await startMacAndRelay(closers, { name: 'studio', drivers: [onA] });
    const b = await startMacAndRelay(closers, { relayUrl: a.relayUrl, name: 'laptop', drivers: [onB] });
    const [idA, idB] = await Promise.all([a, b].map(async (s) => (await s.api('GET', '/api/remote')).json().macId as string));
    const joined = await b.api('POST', '/api/remote/join', { code: (await a.api('POST', '/api/remote/pair')).json().qr });
    await until(async () => (await a.api('GET', '/api/remote')).json().pendingPair !== null);
    await a.api('POST', '/api/remote/pair/confirm', { accept: true, phone: idB, code: joined.json().code });
    await until(() => a.federation.link(idB)?.channel?.ready === true && b.federation.link(idA)?.channel?.ready === true, 10_000);

    const work = makeTmpDir('senders-group');
    const { sessionId: parent } = (await a.api('POST', '/api/sessions', { cwd: work, prompt: 'Build the page', provider: 'other' })).json();
    const { sessionId: child } = await onA.starts[0].tools.spawn!(parent, { prompt: 'Draw the hero', cwd: work, machine: idB });
    await until(() => a.federation.linkOf(child) !== null);
    expect((await sendVia(onA, 0, child, 'Two sizes, please.')).statusCode).toBe(200);
    const from = { id: parent, title: 'Build the page', provider: 'other', providerName: 'Other', machine: { id: idA, name: 'studio' } };
    // Read on B, and on A through B.
    for (const device of [b, a]) {
      expect((await device.api('GET', `/api/sessions/${child}/messages`)).json().queued).toMatchObject([{ text: 'Two sizes, please.', fromSession: from }]);
    }
    // The reply goes the other way.
    await until(() => b.federation.linkOf(parent) !== null);
    expect((await sendVia(onB, 0, parent, 'Both are done.')).statusCode).toBe(200);
    expect((await a.api('GET', `/api/sessions/${parent}/messages`)).json().queued)
      .toMatchObject([{ text: 'Both are done.', fromSession: { id: child, machine: { id: idB, name: 'laptop' } } }]);
  }, 30_000);
});
