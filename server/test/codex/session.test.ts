import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexDriver } from '../../src/providers/codex/driver.js';
import { CODEX_TOOL_SERVER } from '../../src/providers/codex/items.js';
import type { AppServer } from '../../src/providers/codex/process.js';
import type { IssuedToolServer, ToolServerOptions } from '../../src/providers/toolServer.js';
import type { SessionTools } from '../../src/providers/tools.js';
import type { DecisionRequest, DecisionResult, DriverEvent, DriverStart } from '../../src/providers/types.js';

/**
 * What cannot be recorded, because it is a race, a fault, or something Codex
 * should never do: a hand-written app server in its place.
 */

const THREAD = 'thread';
const outputDir = mkdtempSync(join(tmpdir(), 'codex-outputs-'));
afterAll(() => { rmSync(outputDir, { recursive: true, force: true }); });
const settled = () => new Promise((resolve) => { setImmediate(resolve); });

// Only what the driver waits by: an answer still comes when it comes.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

/** Longer than the driver waits for anything that is on its way. */
async function waitedInVain() {
  vi.advanceTimersByTime(5_000);
  await settled();
}

const tool = (name: string, asks: boolean) => ({ name, asks, description: '', inputSchema: {}, handler: () => Promise.resolve({ content: [] }) });
const TOOLS = { tools: [tool('look', false), tool('break', true)] } as unknown as SessionTools;

/** Codex takes the profile it is given. */
const TAKEN = 'taken';

async function started({ tools = false, mode = ':workspace', breaksOn = '', fence, profile, roots = ['/p/src'] }: {
  tools?: boolean; mode?: string; breaksOn?: string; fence?: Partial<SessionTools>; profile?: string; roots?: string[];
} = {}) {
  const written: any[] = [];
  const events: DriverEvent[] = [];
  const asked: { request: DecisionRequest; answer: (result: DecisionResult) => void }[] = [];
  const served: { opts?: ToolServerOptions; tools?: SessionTools; revoked: boolean } = { revoked: false };
  let say: (message: object) => void = () => {};
  let die: (why: string) => void = () => {};
  const driver = new CodexDriver({
    outputDir,
    startAppServer: () => (onLine): AppServer => {
      say = (message) => onLine(JSON.stringify(message));
      const exited = new Promise<{ why: string }>((resolve) => { die = (why) => resolve({ why }); });
      return {
        exited, end: () => die('over'), kill: () => die('killed'),
        write: (line) => {
          const message = JSON.parse(line);
          written.push(message);
          const answers: Record<string, object> = { initialize: { userAgent: 'x/0.180.0' }, 'thread/start': { thread: { id: THREAD }, model: 'm', ...(profile ? { activePermissionProfile: { id: profile === TAKEN ? message.params?.permissions : profile }, sandbox: { type: 'workspaceWrite', writableRoots: roots } } : {}) } };
          if (answers[message.method]) queueMicrotask(() => say({ id: message.id, result: answers[message.method] }));
        },
      };
    },
  });
  let seq = 0;
  const start: DriverStart = {
    sessionId: 's', cwd: '/p', permissionMode: mode, fork: false, appendix: null, tools: tools || fence ? { extra: { ...TOOLS, ...fence } } : {},
    ...(tools || fence ? {
      issueToolServer: (given, opts): IssuedToolServer => {
        served.tools = given;
        served.opts = opts;
        return { url: 'http://127.0.0.1:1/mcp', token: 'token', revoke: () => { served.revoked = true; } };
      },
    } : {}),
  };
  const session = driver.start(start, {
    emit: (event) => {
      if (event.type === breaksOn) throw new Error('disk full');
      events.push(event);
    },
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
    rows: (agent: string | null = null) => events.flatMap((e) => (e.type === 'message' && e.agent === agent ? e.rows : [])),
    notices: () => events.flatMap((e) => (e.type === 'notice' ? [e.row.text] : [])),
    tasks: () => events.flatMap((e) => (e.type === 'task' ? [e.event as any] : [])),
    ended: () => events.filter((e) => e.type === 'turnEnded').length,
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
    begins: (item: object, threadId = THREAD) => s.tell('item/started', { threadId, turnId: 'one', item }),
    ends: (item: object, threadId = THREAD) => s.tell('item/completed', { threadId, turnId: 'one', item }),
    spawns: (threadId: string, call = 'spawn') =>
      s.begins({ id: call, type: 'subAgentActivity', kind: 'started', agentThreadId: threadId, agentPath: `/root/${threadId}` }),
    turnEnds: (id: string, status = 'completed') => s.tell('turn/completed', { turn: { id, status, items: [] } }),
  };
  return s;
}

const command = (id: string) => ({ id, type: 'commandExecution', command: 'ls', status: 'inProgress' });
const commandAsk = (itemId: string, more: object = {}) => ({ itemId, command: 'ls', cwd: '/p', availableDecisions: ['accept', 'cancel'], ...more });
const mcpItem = (id: string, name: string, more: object = {}) =>
  ({ id, type: 'mcpToolCall', server: CODEX_TOOL_SERVER, tool: name, status: 'inProgress', arguments: {}, ...more });
const mcpAsk = (name: string, more: object = {}) => ({
  serverName: CODEX_TOOL_SERVER, environmentId: null, _meta: { codex_approval_kind: 'mcp_tool_call', tool_name: name, tool_params: {} }, ...more,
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

  const taken = (s: Awaited<ReturnType<typeof started>>) => s.events.flatMap((e) => (e.type === 'messageTaken' ? [e.uuid] : []));

  it('is taken once it is in the conversation, not when Codex says yes to it', async () => {
    const s = await started();
    await s.turn('one');
    s.session.send({ text: 'more', images: [], uuid: 'u' });
    await settled();
    await s.reply('turn/steer', { result: { turnId: 'one' } });
    expect(taken(s)).toEqual([]);
    await s.ends({ id: 'm', type: 'userMessage', clientId: 'u', content: [] });
    expect(taken(s)).toEqual(['u']);
    await s.turnEnds('one');
    expect(s.calls('turn/start')).toHaveLength(1);
  });

  it.each(['before', 'after'])('that the turn ends without starts the next one, the yes coming %s the end', async (when) => {
    const s = await started();
    await s.turn('one');
    s.session.send({ text: 'more', images: [], uuid: 'u' });
    await settled();
    if (when === 'before') await s.reply('turn/steer', { result: { turnId: 'one' } });
    await s.turnEnds('one', 'interrupted');
    if (when === 'after') await s.reply('turn/steer', { result: { turnId: 'one' } });
    await settled();
    expect(s.calls('turn/start').map(({ params }) => params.input[0].text)).toEqual(['go', 'more']);
    expect(s.calls('turn/steer')).toHaveLength(1);
    expect(taken(s)).toEqual([]);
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

describe('what Orbital cannot deal with', () => {
  it.each(['message', 'turnEnded'])('ends that session with the reason, not the server (%s)', async (type) => {
    const s = await started({ breaksOn: type });
    await s.turn('one');
    if (type === 'message') await s.ends({ id: 'a', type: 'agentMessage', text: 'Done' });
    else await s.turnEnds('one');
    await s.session.exited;
    expect(s.events.at(-1)).toMatchObject({ type: 'exited', failure: { error: { message: 'disk full' } } });
  });
});

describe('a change of the model', () => {
  it('goes with the next turn too when Codex refuses the one it was sent with', async () => {
    const s = await started();
    await s.session.setModel!('better', 'high');
    s.session.send({ text: 'go', images: [] });
    await settled();
    await s.reply('turn/start', { error: { code: -32600, message: 'no' } });
    s.session.send({ text: 'again', images: [] });
    await settled();
    expect(s.calls('turn/start')[1].params).toMatchObject({ model: 'better', effort: 'high' });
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

describe('a session that may write to some paths only', () => {
  const fence = {
    writesOnly: ['/p/src'], asksNobody: true, guardEdit: (file: string) => (file.startsWith('/p/src/') ? null : `${file} is not yours`),
  };
  const change = (id: string, path: string) => ({ id, type: 'fileChange', status: 'inProgress', changes: [{ path, kind: { type: 'update' }, diff: '+a' }] });

  it('runs in a sandbox of its own in every mode, and has nobody to ask', async () => {
    const s = await started({ fence, profile: TAKEN, mode: ':danger-full-access' });
    const { params } = s.calls('thread/start')[0];
    expect(params).toMatchObject({ permissions: expect.stringMatching(/^orbital-writes-/), approvalPolicy: 'never', approvalsReviewer: 'user' });
    expect(params.config[`permissions.${params.permissions}`]).toEqual({
      extends: ':read-only', filesystem: { ':tmpdir': 'write', ':slash_tmp': 'write', '/p/src': 'write' },
    });
    expect(s.served.tools?.tools.map(({ name }) => name)).toEqual(['look', 'break']);
    await s.session.setMode?.(':read-only');
    await s.turn('one');
    expect(s.calls('turn/start')[0].params).toMatchObject({ permissions: expect.stringMatching(/^orbital-reads-/) });
  });

  it('does not go on with a Codex that took another sandbox', async () => {
    // Another profile, or ours with a folder that the project's own configuration added.
    for (const taken of [{ profile: ':workspace' }, { profile: TAKEN, roots: ['/p/src', '/p/docs'] }]) {
      const s = await started({ fence, ...taken });
      s.session.send({ text: 'go', images: [] });
      await settled();
      expect(s.calls('turn/start')).toEqual([]);
      expect(s.notices().join()).toMatch(/did not keep to the paths/);
    }
  });

  it('is told no outside them without a card, and asks for the rest as any other', async () => {
    const s = await started({ fence, profile: TAKEN });
    await s.turn('one');
    await s.begins(change('out', '/p/docs/a.md'));
    await s.ask(1, 'item/fileChange/requestApproval', { itemId: 'out' });
    await s.ask(2, 'item/permissions/requestApproval', { itemId: 'more', cwd: '/p', permissions: { network: null, fileSystem: { write: ['/p'] } } });
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toEqual([{ decision: 'decline' }]);
    expect(s.answersTo(2)).toEqual([{ permissions: {}, scope: 'turn' }]);
    expect(JSON.stringify(s.calls('turn/steer'))).toContain('/p/docs/a.md is not yours');
    await s.begins(change('in', '/p/src/a.ts'));
    await s.ask(3, 'item/fileChange/requestApproval', { itemId: 'in' });
    expect(s.asked).toHaveLength(1);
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
    // One of a thread nothing has named yet waits to hear whose it is.
    await waitedInVain();
    expect(s.asked).toHaveLength(1);
    expect(s.answersTo(1)).toEqual([]);
  });

  it('nor to a form of a server, which is declined', async () => {
    const s = await started({ tools: true });
    await s.ask(1, elicitation, { serverName: CODEX_TOOL_SERVER, mode: 'form', message: 'Your password?', _meta: null });
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toMatchObject([{ action: 'decline' }]);
  });
});

describe('a call that reached Orbital’s tools', () => {
  it('is the main loop’s only when Codex says its thread makes it', async () => {
    const s = await started({ tools: true });
    const whose = (meta?: Record<string, unknown>) => s.served.opts!.identify!({ name: 'look', args: {}, meta });
    expect(whose({ threadId: THREAD, callId: 'i' })).toEqual({ id: 'i', subagent: false });
    expect(whose({ threadId: 'child', callId: 'i' })).toEqual({ id: 'i', subagent: true });
    expect(whose({ callId: 'i' })).toBeUndefined();
    expect(whose()).toBeUndefined();
  });
});

describe('what waits for the user', () => {
  it('is one line for the main loop and its subagents, and a turn that ends takes only its own', async () => {
    const s = await started();
    await s.turn('one');
    await s.spawns('kid');
    await s.ask(1, approval, commandAsk('a'));
    await s.ask(2, approval, commandAsk('b'));
    await s.ask(3, approval, commandAsk('c', { threadId: 'kid' }));
    expect(s.asked).toHaveLength(1);
    await s.turnEnds('one', 'interrupted');
    expect(s.asked[0].request.signal.aborted).toBe(true);
    expect(s.asked).toHaveLength(2);
    expect(s.asked[1].request.agent?.call()).toBe('spawn');
    s.asked[1].answer({ allowed: true, byUser: true });
    await settled();
    expect(s.answersTo(3)).toEqual([{ decision: 'accept' }]);
  });

  it('is asked in its own transcript, once the thread that asks is known', async () => {
    const s = await started();
    await s.turn('one');
    await s.ask(1, approval, commandAsk('c', { threadId: 'kid' }));
    expect(s.asked).toHaveLength(0);
    await s.spawns('kid');
    expect(s.asked).toHaveLength(1);
    expect(s.rows('spawn')).toMatchObject([{ role: 'tool_use', id: s.asked[0].request.id }]);
  });

  it('refused with words to a subagent, gives them to the main loop', async () => {
    const s = await started();
    await s.turn('one');
    await s.spawns('kid');
    await s.ask(1, approval, commandAsk('c', { threadId: 'kid' }));
    s.asked[0].answer({ allowed: false, byUser: true, message: 'x', reason: 'Look first.' });
    await settled();
    expect(s.answersTo(1)).toEqual([{ decision: 'decline' }]);
    expect(s.calls('turn/steer')).toMatchObject([{ params: { threadId: THREAD, input: [{ text: 'Look first.' }] } }]);
  });

  it('never is a secret', async () => {
    const s = await started({ mode: 'plan' });
    await s.turn('one');
    const question = (id: string, isSecret: boolean) => ({ id, question: `${id}?`, header: '', isSecret, options: [] });
    await s.ask(1, 'item/tool/requestUserInput', { itemId: 'q', questions: [question('key', true)] });
    expect(s.asked).toHaveLength(0);
    expect(s.answersTo(1)).toEqual([{ answers: { key: { answers: [] } } }]);
    await s.ask(2, 'item/tool/requestUserInput', { itemId: 'r', questions: [question('key', true), question('name', false)] });
    expect(s.asked[0].request.input).toMatchObject({ questions: [{ question: 'name?' }] });
  });
});

describe('a subagent', () => {
  it('has what came from its thread before anything named it, in order and once', async () => {
    const s = await started();
    await s.turn('one');
    await s.tell('turn/started', { threadId: 'kid', turn: { id: 'k1' } });
    await s.begins(command('c'), 'kid');
    await s.ends({ ...command('c'), status: 'completed', exitCode: 0, aggregatedOutput: 'x' }, 'kid');
    expect(s.tasks()).toEqual([]);
    await s.spawns('kid');
    expect(s.tasks()).toMatchObject([{ subtype: 'task_started', task_id: 'kid', tool_use_id: 'spawn' }]);
    expect(s.rows('spawn').map(({ role }) => role)).toEqual(['tool_use', 'tool_result']);
    expect(s.rows().some(({ id }) => id === 'c')).toBe(false);
  });

  it('works on when the main turn ends, and its own end ends no turn', async () => {
    const s = await started();
    await s.turn('one');
    await s.spawns('kid');
    await s.tell('turn/started', { threadId: 'kid', turn: { id: 'k1' } });
    await s.turnEnds('one');
    expect(s.ended()).toBe(1);
    expect(s.tasks()).toHaveLength(1);
    await s.tell('turn/completed', { threadId: 'kid', turn: { id: 'k1', status: 'completed', items: [] } });
    expect(s.ended()).toBe(1);
    expect(s.tasks().at(-1)).toMatchObject({ subtype: 'task_notification', task_id: 'kid', status: 'completed' });
  });

  it('is not ended by an old turn whose end is dealt with after the next began', async () => {
    const s = await started();
    await s.turn('one');
    await s.spawns('kid');
    await s.tell('turn/started', { threadId: 'kid', turn: { id: 'k1' } });
    // The end waits to hear about the command.
    await s.begins(command('c'), 'kid');
    await s.tell('turn/completed', { threadId: 'kid', turn: { id: 'k1', status: 'completed', items: [] } });
    await s.tell('turn/started', { threadId: 'kid', turn: { id: 'k2' } });
    await s.ends({ ...command('c'), status: 'completed', exitCode: 0, aggregatedOutput: '' }, 'kid');
    await s.reply('thread/backgroundTerminals/list', { result: { data: [] } });
    expect(s.tasks()).toHaveLength(1);
    await s.tell('turn/completed', { threadId: 'kid', turn: { id: 'k2', status: 'interrupted', items: [] } });
    expect(s.tasks().at(-1)).toMatchObject({ subtype: 'task_notification', status: 'stopped' });
  });
});

describe('a command that is open when its turn ends', () => {
  const listed = { result: { data: [{ itemId: 'c', processId: '7' }] } };
  const over = (aggregatedOutput: string, exitCode = 0) => ({ ...command('c'), status: 'completed', exitCode, aggregatedOutput });

  it('is no task when it ends while Codex is asked what still runs', async () => {
    const s = await started();
    await s.turn('one');
    await s.begins(command('c'));
    await s.turnEnds('one');
    expect(s.ended()).toBe(0);
    await s.ends(over('x'));
    await s.reply('thread/backgroundTerminals/list', listed);
    expect(s.tasks()).toEqual([]);
    expect(s.ended()).toBe(1);
  });

  it.each([
    ['refuses to say', (s: Awaited<ReturnType<typeof started>>) => s.reply('thread/backgroundTerminals/list', { error: { code: -32600, message: 'unknown variant' } })],
    ['never says', waitedInVain],
  ])('does not hold the turn when Codex %s', async (_what, comes) => {
    const s = await started();
    await s.turn('one');
    await s.begins(command('c'));
    await s.turnEnds('one');
    await comes(s);
    expect(s.tasks()).toEqual([]);
    expect(s.ended()).toBe(1);
  });

  it('has all of its output in the end, with what Codex did not stream', async () => {
    const s = await started();
    await s.turn('one');
    await s.begins(command('c'));
    await s.turnEnds('one');
    await s.reply('thread/backgroundTerminals/list', listed);
    await s.tell('item/commandExecution/outputDelta', { turnId: 'one', itemId: 'c', delta: 'late\n' });
    const { outputPath } = s.session.launchingCall!('c')!;
    expect(readFileSync(outputPath!, 'utf8')).toBe('late\n');
    await s.ends(over('early\nlate\n', 3));
    expect(readFileSync(outputPath!, 'utf8')).toBe('early\nlate\n[exited with code 3]\n');
    expect(s.tasks().at(-1)).toMatchObject({ subtype: 'task_notification', status: 'failed' });
  });

  it('is not said to be stopped when Codex did not stop it', async () => {
    const s = await started();
    await s.turn('one');
    await s.begins(command('c'));
    await s.turnEnds('one');
    await s.reply('thread/backgroundTerminals/list', listed);
    const stopped = s.session.stopTask!('c');
    await settled();
    await s.reply('thread/backgroundTerminals/terminate', { result: { terminated: false } });
    expect(await stopped).toBe(false);
    await s.ends(over(''));
    expect(s.tasks().at(-1)).toMatchObject({ status: 'completed' });
  });
});

describe('a plan', () => {
  const plan = { id: 'p', type: 'plan', text: '1. Look' };

  it('is not asked about when a message is already waiting, which goes on without it', async () => {
    const s = await started({ mode: 'plan' });
    await s.turn('one');
    await s.ends(plan);
    s.session.send({ text: 'wait', images: [] });
    await settled();
    await s.reply('turn/steer', { error: { code: -32600, message: 'no active turn to steer' } });
    await s.turnEnds('one');
    expect(s.asked).toHaveLength(0);
    expect(s.rows().at(-1)).toMatchObject({ role: 'tool_result', isError: true });
    expect(s.calls('turn/start').at(-1).params.input[0].text).toBe('wait');
  });

  it('approved goes on in the mode the session was put in meanwhile, out of Codex’s plan mode', async () => {
    const s = await started({ mode: 'plan' });
    await s.turn('one');
    expect(s.calls('turn/start')[0].params.collaborationMode.mode).toBe('plan');
    await s.ends(plan);
    await s.turnEnds('one');
    await s.session.setMode!(':danger-full-access');
    s.asked[0].answer({ allowed: true, byUser: true });
    await settled();
    expect(s.calls('turn/start')[1].params).toMatchObject({
      permissions: ':danger-full-access', approvalPolicy: 'never', collaborationMode: { mode: 'default' },
    });
    // To the Runner it is one turn, and nothing was said to hold only later.
    expect(s.ended()).toBe(0);
    expect(s.notices()).toEqual([]);
  });

  it('is let go when its turn is stopped, and the turn is over', async () => {
    const s = await started({ mode: 'plan' });
    await s.turn('one');
    await s.ends(plan);
    await s.turnEnds('one');
    s.asked[0].answer({ allowed: false, message: 'stopped' });
    await settled();
    expect(s.ended()).toBe(1);
    expect(s.calls('turn/start')).toHaveLength(1);
  });
});

describe('/compact', () => {
  it('that Codex refuses says why and ends the turn, and the next message goes', async () => {
    const s = await started();
    s.session.send({ text: '/compact', images: [] });
    await settled();
    await s.reply('thread/compact/start', { error: { code: -32600, message: 'nothing to compact' } });
    expect(s.notices()).toEqual(['nothing to compact']);
    expect(s.ended()).toBe(1);
    await s.turn('one', 'next');
    expect(s.calls('turn/start')).toHaveLength(1);
  });

  it('after which no turn comes does not leave the session working', async () => {
    const s = await started();
    s.session.send({ text: '/compact', images: [] });
    await settled();
    await s.reply('thread/compact/start', { result: {} });
    expect(s.ended()).toBe(0);
    await waitedInVain();
    expect(s.ended()).toBe(1);
  });
});
