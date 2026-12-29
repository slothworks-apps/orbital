import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { Hub } from '../src/api/hub.js';
import { keepBooks } from '../src/conversation/bookkeeping.js';
import { ProviderConversations } from '../src/conversation/provider.js';
import { sessions } from '../src/db/schema.js';
import { SENT_TURN_PREFIX } from '../src/runner/runner.js';
import type { ChatMessage } from '../src/types.js';
import { openTmpDb } from './tmp.js';

/** A conversation of `turns` turns of three rows, handed out by the page as Codex does: turns, and a cursor of its own. */
function threadOf(turns: number) {
  const rows = (turn: number): ChatMessage[] => [0, 1, 2].map((i) => ({
    id: `t${turn}:${i}`, role: i === 0 ? 'user' : 'assistant', text: `${turn}/${i}`, uuid: `u${turn}:${i}`,
    timestamp: new Date(Date.UTC(2026, 0, 1, 0, turn, i)).toISOString(),
  }));
  const asked: (string | undefined)[] = [];
  const thread = {
    turns, asked, stale: false,
    async page(_of: unknown, { before, turns: n }: { before?: string; turns: number }) {
      asked.push(before);
      if (before !== undefined && thread.stale) {
        thread.stale = false;
        throw new Error('no such cursor');
      }
      const end = before === undefined ? thread.turns : Number(before);
      const start = Math.max(0, end - n);
      return {
        rows: Array.from({ length: end - start }, (_, i) => rows(start + i)).flat(),
        before: start === 0 ? null : String(start),
      };
    },
  };
  return thread;
}

const conversationsOf = (history: ReturnType<typeof threadOf>, now?: () => number) =>
  new ProviderConversations((id) => (id === 'file' ? null : { history, providerSessionId: id === 'unborn' ? null : 'thread' }), now);

describe('a conversation its provider keeps, by the page', () => {
  it('goes back to its start with every row once, in order', async () => {
    const thread = threadOf(53);
    const conversations = conversationsOf(thread);
    let all: ChatMessage[] = [];
    for (let before: string | undefined; ;) {
      const page = await conversations.page('s', { ...(before ? { before } : {}), limit: 7 });
      all = [...page.messages, ...all];
      expect(page.start).toBe(all.length === 53 * 3);
      if (page.start) break;
      expect(page.messages).toHaveLength(7);
      before = page.messages[0].id;
    }
    expect(all.map(({ id }) => id)).toEqual(Array.from({ length: 53 }, (_, t) => [0, 1, 2].map((i) => `t${t}:${i}`)).flat());
    expect((await conversations.page('s', { before: 't0:0', limit: 7 })).messages).toEqual([]);
  });

  it('is not moved by turns that come while it is read', async () => {
    const thread = threadOf(30);
    const conversations = conversationsOf(thread);
    const newest = await conversations.page('s', { limit: 4 });
    thread.turns = 60;
    const older = await conversations.page('s', { before: newest.messages[0].id, limit: 4 });
    expect([...older.messages, ...newest.messages].map(({ id }) => id))
      .toEqual(['t27:1', 't27:2', 't28:0', 't28:1', 't28:2', 't29:0', 't29:1', 't29:2']);
  });

  it('answers nothing before a row the conversation does not have', async () => {
    expect((await conversationsOf(threadOf(30)).page('s', { before: 'local:1', limit: 5 })).messages).toEqual([]);
  });

  it('looks for the row from the newest again where the provider took its cursor back', async () => {
    const thread = threadOf(50);
    const conversations = conversationsOf(thread);
    let page = await conversations.page('s', { limit: 100 });
    expect(page.messages[0].id).toBe('t16:2');
    thread.asked.length = 0;
    await conversations.page('s', { before: 't16:2', limit: 1 });
    expect(thread.asked).toEqual(['30']);
    thread.stale = true;
    page = await conversations.page('s', { before: 't16:2', limit: 1 });
    expect(page.messages.map(({ id }) => id)).toEqual(['t16:1']);
  });

  it('is empty before the provider named it', async () => {
    const thread = threadOf(3);
    expect((await conversationsOf(thread).page('unborn', { limit: 5 })).messages).toEqual([]);
    expect(thread.asked).toEqual([]);
  });
});

describe('a conversation its provider keeps, whole', () => {
  it('is read once until it goes on, or a while has passed', async () => {
    let now = 0;
    const thread = threadOf(60);
    const conversations = conversationsOf(thread, () => now);
    await Promise.all([conversations.load('s'), conversations.load('s')]);
    expect(conversations.whole('s').messages).toHaveLength(180);
    expect(thread.asked).toHaveLength(2);
    await conversations.load('s');
    expect(thread.asked).toHaveLength(2);
    const { stamp } = conversations.whole('s');
    conversations.changed('s');
    await conversations.load('s');
    expect(thread.asked).toHaveLength(4);
    expect(conversations.whole('s').stamp).not.toBe(stamp);
    now += 60_000;
    await conversations.load('s');
    expect(thread.asked).toHaveLength(6);
  });

  it('leaves a session with a file alone', async () => {
    const thread = threadOf(1);
    await conversationsOf(thread).load('file');
    expect(thread.asked).toEqual([]);
  });
});

describe('the row of a session without a transcript file', () => {
  let stop = () => {};
  afterEach(() => stop());

  it('is kept from what the session says', () => {
    const db = openTmpDb('books');
    db.insert(sessions).values([
      { id: 's', projectDir: '', cwd: '/w', source: 'web', provider: 'other', lastAt: 1 },
      { id: 'claude', projectDir: '', cwd: '/w', source: 'web', lastAt: 1 },
    ]).run();
    const hub = new Hub();
    const heard: string[] = [];
    stop = keepBooks({
      db, hub, keeps: (id) => id === 's', onChange: () => {}, republish: () => {},
      onRows: (_id, rows) => heard.push(...rows.map(({ id }) => id)),
    });
    const say = (topic: string, message: Partial<ChatMessage>) => hub.publish(topic, { event: 'message', message });
    // Told by the route and by the Runner.
    say('session:s', { id: `${SENT_TURN_PREFIX}1`, role: 'user', text: 'Fix the login' });
    say('session:s', { id: `${SENT_TURN_PREFIX}1`, role: 'user', text: 'Fix the login' });
    say('session:s', { id: '2', role: 'tool_use' });
    say('session:s', { id: '3', role: 'assistant', text: 'Done' });
    say('session:claude', { id: '4', role: 'user', text: 'Hello' });
    hub.publish('session:s', { event: 'turn_result' });
    const row = (id: string) => db.select().from(sessions).where(eq(sessions.id, id)).get()!;
    expect(row('s')).toMatchObject({ title: 'Fix the login', messageCount: 2 });
    expect(row('s').lastAt).toBeGreaterThan(1);
    expect(row('claude')).toMatchObject({ title: '', messageCount: 0, lastAt: 1 });
    expect(heard).toEqual([`${SENT_TURN_PREFIX}1`, '2', '3']);
  });
});
