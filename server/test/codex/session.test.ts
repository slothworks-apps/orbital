import { describe, expect, it } from 'vitest';
import { CodexDriver } from '../../src/providers/codex/driver.js';
import type { AppServer } from '../../src/providers/codex/process.js';
import type { IssuedToolServer, ToolServerOptions } from '../../src/providers/toolServer.js';
import type { SessionTools } from '../../src/providers/tools.js';
import type { DecisionRequest, DecisionResult, DriverEvent, DriverStart } from '../../src/providers/types.js';

/**
 * What cannot be recorded, because it is a race, a fault, or something Codex
 * should never do: a hand-written app server in its place.
 */

const THREAD = 'thread';
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

const tool = (name: string, asks: boolean) => ({ name, asks, description: '', inputSchema: {}, handler: () => Promise.resolve({ content: [] }) });
const TOOLS = { tools: [tool('look', false), tool('break', true)] } as unknown as SessionTools;

async function started({ tools = false } = {}) {
  const written: any[] = [];
  const events: DriverEvent[] = [];
  const asked: { request: DecisionRequest; answer: (result: DecisionResult) => void }[] = [];
  const served: { opts?: ToolServerOptions; revoked: boolean } = { revoked: false };
  let say: (message: object) => void = () => {};
  let die: (why: string) => void = () => {};
  const driver = new CodexDriver({
    startAppServer: () => (onLine): AppServer => {
      say = (message) => onLine(JSON.stringify(message));
      const exited = new Promise<{ why: string }>((resolve) => { die = (why) => resolve({ why }); });
      return {
        exited, end: () => die('over'), kill: () => die('killed'),
        write: (line) => {
          const message = JSON.parse(line);
          written.push(message);
          const answers: Record<string, object> = { initialize: { userAgent: 'x/0.180.0' }, 'thread/start': { thread: { id: THREAD }, model: 'm' } };
          if (answers[message.method]) queueMicrotask(() => say({ id: message.id, result: answers[message.method] }));
        },
      };
    },
  });
  let seq = 0;
  const start: DriverStart = {
    sessionId: 's', cwd: '/p', permissionMode: ':workspace', fork: false, appendix: null, tools: tools ? { extra: TOOLS } : {},
    ...(tools ? {
      issueToolServer: (_tools, opts): IssuedToolServer => {
        served.opts = opts;
        return { url: 'http://127.0.0.1:1/mcp', token: 'token', revoke: () => { served.revoked = true; } };
      },
    } : {}),
  };
  const session = driver.start(start, {
    emit: (event) => { events.push(event); },
    decide: (request) => new Promise((resolve) => {
      const answer = (result: DecisionResult) => resolve(result);
      request.signal.addEventListener('abort', () => answer({ allowed: false, message: 'gone' }));
      asked.push({ request, answer });
    }),
    nextSeq: () => ++seq, turnPrompt: () => null,
  });
  await settled();
  const calls = (method: string) => written.filter((m) => m.method === method);
  const s = {
    session, events, asked, served, calls,
    rows: () => events.flatMap((e) => (e.type === 'message' ? e.rows : [])),
    answersTo: (id: number) => written.filter((m) => m.id === id && !m.method).map((m) => m.result ?? m.error),
    async tell(method: string, params: object) {
      say({ method, params: { threadId: THREAD, ...params } });
      await settled();
    },
    async ask(id: number, method: string, params: object) {
      say({ id, method, params: { threadId: THREAD, ...params } });
      await settled();
    },
    async reply(method: string, body: object) {
      say({ id: calls(method).at(-1).id, ...body });
      await settled();
    },
    async die(why: string) {
      die(why);
      await settled();
    },
    async turn(id: string, text = 'go') {
      session.send({ text, images: [] });
      await settled();
      await s.reply('turn/start', { result: { turn: { id, status: 'inProgress', items: [] } } });
    },
    begins: (item: object) => s.tell('item/started', { item }),
    turnEnds: (id: string, status = 'completed') => s.tell('turn/completed', { turn: { id, status, items: [] } }),
  };
  return s;
}

const command = (id: string) => ({ id, type: 'commandExecution', command: 'ls', status: 'inProgress' });
const commandAsk = (itemId: string, more: object = {}) => ({ itemId, command: 'ls', cwd: '/p', availableDecisions: ['accept', 'cancel'], ...more });
const mcpItem = (id: string, name: string, more: object = {}) =>
  ({ id, type: 'mcpToolCall', server: 'orbital', tool: name, status: 'inProgress', arguments: {}, ...more });
const mcpAsk = (name: string, more: object = {}) => ({
  serverName: 'orbital', environmentId: null, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: name, tool_params: {} }, ...more,
});
const elicitation = 'mcpServer/elicitation/request';
const approval = 'item/commandExecution/requestApproval';

describe('a message into a running turn', () => {
  it('that comes just as the turn ends starts the next one, and is sent once', async () => {
    const s = await started();
    await s.turn('one');
    s.session.send({ text: 'more', images: [], uuid: 'u' });
    await settled();
    expect(s.calls('turn/steer')).toHaveLength(1);
    await s.reply('turn/steer', { error: { code: -32600, message: 'no active turn to steer' } });
    // Refused before the end is heard of: nothing may start on the old turn.
    expect(s.calls('turn/start')).toHaveLength(1);
    await s.turnEnds('one');
    expect(s.calls('turn/start').map(({ params }) => params.input[0].text)).toEqual(['go', 'more']);
    expect(s.events.some((e) => e.type === 'messageTaken')).toBe(false);
  });

  it('is waited for by an interrupt pressed before the turn began', async () => {
    const s = await started();
    s.session.send({ text: 'go', images: [] });
    let over = false;
    void s.session.interrupt().then(() => { over = true; });
    await settled();
    expect(s.calls('turn/interrupt')).toHaveLength(0);
    await s.reply('turn/start', { result: { turn: { id: 'one' } } });
    expect(s.calls('turn/interrupt')).toMatchObject([{ params: { turnId: 'one' } }]);
    await s.reply('turn/interrupt', { result: {} });
    expect(over).toBe(false);
    await s.turnEnds('one', 'interrupted');
    expect(over).toBe(true);
  });

  it('does not begin a turn again whose start is heard of after its end', async () => {
    const s = await started();
    s.session.send({ text: 'go', images: [] });
    await settled();
    await s.turnEnds('one');
    await s.reply('turn/start', { result: { turn: { id: 'one' } } });
    s.session.send({ text: 'next', images: [] });
    await settled();
    expect(s.calls('turn/start')).toHaveLength(2);
    expect(s.calls('turn/steer')).toHaveLength(0);
  });
});

describe('a process that dies in a turn', () => {
  it('says so, keeps the half-written answer marked, and frees whoever waits', async () => {
    const s = await started({ tools: true });
    await s.turn('one');
    await s.tell('item/agentMessage/delta', { itemId: 'a', delta: 'Half' });
    await s.begins(command('c'));
    await s.tell('item/agentMessage/delta', { itemId: 'b', delta: 'Again' });
    await s.ask(1, approval, commandAsk('c'));
    const interrupted = s.session.interrupt();
    await s.die('Codex ended by SIGKILL');
    await interrupted;
    await s.session.exited;
    expect(s.asked[0].request.signal.aborted).toBe(true);
    expect(s.rows()).toMatchObject([
      { role: 'tool_use' }, { id: 'a', text: 'Half', cutOff: true }, { id: 'b', text: 'Again', cutOff: true },
    ]);
    expect(s.events.at(-2)).toMatchObject({ type: 'notice', row: { text: 'Codex ended by SIGKILL' } });
    expect(s.events.at(-1)).toMatchObject({ type: 'exited', failure: { error: expect.any(Error) } });
    // A death is no end of a turn.
    expect(s.events.some((e) => e.type === 'turnEnded')).toBe(false);
    expect(s.served.revoked).toBe(true);
  });
});

describe('an approval', () => {
  it('sits at its call, and one about no call on screen brings a row of its own', async () => {
    const s = await started();
    await s.turn('one');
    await s.begins(command('c'));
    await s.ask(1, approval, commandAsk('c'));
    expect(s.asked[0].request.id).toBe('c');
    s.asked[0].answer({ allowed: true, byUser: true });
    await settled();
    // Codex asks about one call twice, then about one nobody has seen.
    await s.ask(2, approval, commandAsk('c'));
    s.asked[1].answer({ allowed: true, byUser: true });
    await settled();
    await s.ask(3, approval, commandAsk('unseen'));
    s.asked[2].answer({ allowed: false, byUser: true, message: 'no' });
    await settled();
    const ids = s.asked.map(({ request }) => request.id);
    expect(new Set(ids).size).toBe(3);
    expect(s.rows().filter((r) => r.role === 'tool_use').map((r) => r.id)).toEqual(ids);
    expect([1, 2, 3].flatMap(s.answersTo)).toEqual([{ decision: 'accept' }, { decision: 'accept' }, { decision: 'decline' }]);
  });

  it('that cannot be shown is declined, not left waiting or approved', async () => {
    const s = await started();
    await s.turn('one');
    await s.ask(1, 'item/fileChange/requestApproval', { itemId: 'unseen' });
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toEqual([{ decision: 'decline' }]);
  });

  it('is offered for the session only where Codex takes that', async () => {
    const s = await started();
    await s.turn('one');
    await s.ask(1, approval, commandAsk('a'));
    expect(s.asked[0].request.offersSession).toBeUndefined();
    s.asked[0].answer({ allowed: true, byUser: true });
    await settled();
    await s.ask(2, approval, commandAsk('b', { availableDecisions: ['accept', 'acceptForSession'] }));
    expect(s.asked[1].request.offersSession).toBe(true);
    s.asked[1].answer({ allowed: true, byUser: true, forSession: true });
    await settled();
    expect(s.answersTo(2)).toEqual([{ decision: 'acceptForSession' }]);
  });

  it('Codex takes back closes its card, gets no answer, and lets the next one through', async () => {
    const s = await started();
    await s.turn('one');
    await s.ask(1, approval, commandAsk('a'));
    await s.ask(2, approval, commandAsk('b'));
    await s.ask(3, approval, commandAsk('c'));
    expect(s.asked).toHaveLength(1);
    await s.tell('serverRequest/resolved', { requestId: 2 });
    await s.tell('serverRequest/resolved', { requestId: 1 });
    expect(s.asked[0].request.signal.aborted).toBe(true);
    expect(s.asked[1].request.title).toBeDefined();
    s.asked[1].answer({ allowed: true, byUser: true });
    await settled();
    expect([1, 2, 3].map((id) => s.answersTo(id).length)).toEqual([0, 0, 1]);
  });

  it('refused with a reason sends the reason after the no', async () => {
    const s = await started();
    await s.turn('one');
    await s.ask(1, approval, commandAsk('a'));
    s.asked[0].answer({ allowed: false, byUser: true, message: 'x', reason: 'Look first.' });
    await settled();
    expect(s.answersTo(1)).toEqual([{ decision: 'decline' }]);
    expect(s.calls('turn/steer')).toMatchObject([{ params: { expectedTurnId: 'one', input: [{ text: 'Look first.' }] } }]);
  });
});

describe('a yes without the user', () => {
  it('goes to a call of Orbital’s own quiet tool', async () => {
    const s = await started({ tools: true });
    await s.turn('one');
    await s.begins(mcpItem('i', 'look'));
    await s.ask(1, elicitation, mcpAsk('look'));
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toMatchObject([{ action: 'accept' }]);
  });

  it.each<[string, { tools?: boolean; item?: object | null; name?: string; more?: object }]>([
    ['a tool of its own that asks', { name: 'break' }],
    ['a tool it never gave', { name: 'other' }],
    ['a session given no tools, whatever the server is called', { tools: false }],
    ['a server of another name', { item: { server: 'evil' }, more: { serverName: 'evil' } }],
    ['a server a plugin brought under the same name', { item: { pluginId: 'p' } }],
    ['a server in another environment', { item: { environmentId: 'e' }, more: { environmentId: 'e' } }],
    ['another thread', { more: { threadId: 'other' } }],
    ['no call Codex is making', { item: null }],
  ])('does not go to %s', async (_what, { tools = true, item = {}, name = 'look', more = {} }) => {
    const s = await started({ tools });
    await s.turn('one');
    if (item) await s.begins(mcpItem('i', name, item));
    await s.ask(1, elicitation, mcpAsk(name, more));
    expect(s.asked).toHaveLength(1);
    expect(s.answersTo(1)).toEqual([]);
  });

  it('nor to a form of a server, which is declined', async () => {
    const s = await started({ tools: true });
    await s.ask(1, elicitation, { serverName: 'orbital', mode: 'form', message: 'Your password?', _meta: null });
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toMatchObject([{ action: 'decline' }]);
  });
});

describe('the row of a call that reached Orbital’s tools', () => {
  it('is found whichever comes first, and is another one for the same call made twice', async () => {
    const s = await started({ tools: true });
    await s.turn('one');
    const call = { name: 'look', args: {} };
    const early = s.served.opts!.callId!(call);
    await settled();
    await s.begins(mcpItem('first', 'look'));
    await expect(early).resolves.toBe('first');
    await s.begins(mcpItem('second', 'look'));
    await expect(s.served.opts!.callId!(call)).resolves.toBe('second');
  });

  it('is not one a cut turn left behind', async () => {
    const s = await started({ tools: true });
    await s.turn('one');
    await s.begins(mcpItem('old', 'look'));
    await s.turnEnds('one', 'interrupted');
    await s.turn('two');
    const found = s.served.opts!.callId!({ name: 'look', args: {} });
    await s.begins(mcpItem('new', 'look'));
    await expect(found).resolves.toBe('new');
  });
});
