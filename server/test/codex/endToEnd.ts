import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { CODEX_ENABLED_KEY, CODEX_PATH_KEY, type ApiProvider } from '@orbital/shared/providers';
import { SESSION_NOTES_ENABLED_KEY } from '@orbital/shared/notes';
import { WebSocket } from 'ws';
import { API_TOKEN_FILE } from '../../src/auth/token.js';
import { openDb } from '../../src/db/database.js';
import { settings } from '../../src/db/schema.js';
import { codexEnv, connect, findCodex, startAppServer } from '../../src/providers/codex/process.js';
import type { ChatMessage } from '../../src/types.js';
import { accountEnv, startAccount, type AccountServer } from './account.js';
import { NO_NETWORK } from './live.js';
import { configFor, startModel, type Model, type Part } from './model.js';

/**
 * Drives the real server with a real Codex and a made-up model, over HTTP and
 * WebSocket as a client does: launch, stream, approve, refuse, write into a
 * turn, interrupt, end, restart the server, go on, read it all again.
 * Everything is in a folder of its own, and a `claude` that only writes down
 * that it was called stands in for the real one. How to use it:
 * docs/ops/record-codex-sessions-for-the-tests.md.
 *
 *   npx tsx test/codex/endToEnd.ts [--codex <path>] [--keep]
 */

const SERVER_DIR = fileURLToPath(new URL('../..', import.meta.url));
const GIVE_UP_AFTER_MS = 30_000;
const LOOK_EVERY_MS = 25;
const OURS = 'mcp__io_slothworks_orbital';

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const askFor = (what: string): Part => ({
  call: 'exec_command',
  args: { cmd: `echo ${what}`, sandbox_permissions: 'require_escalated', justification: `May I run ${what}?` },
});

/** Does what the user's last words name. */
const model: Model = ({ user, results, agent, model: name, effort, whole }) => {
  // Orbital's own question: the first message is as good a name as any.
  if (whole.includes('You name work sessions. You are given the first message')) return [{ say: user }];
  if (whole.includes('You name work sessions.')) return [{ say: 'A fitting name' }];
  if (whole.includes('You name the git branch and the work session')) return [{ say: 'feat/where-it-is\nWhere it is' }];
  if (whole.includes('You write a short narration')) return [{ say: 'No story of this one.' }];
  const said = results.at(-1) ?? '';
  if (agent !== undefined) return results.length > 0 ? [{ say: `Orbital said: ${said}` }] : [{ call: 'notes_add', args: { title: 'Mine', body: 'x', asked: false }, namespace: OURS }];
  const does: Record<string, () => Part[]> = {
    // First, since a harness's words have others of these in them.
    'Tick it': () => (results.length > 0 ? [{ say: 'Ticked.' }] : [{
      call: 'harness_complete_step', args: { step_id: 'look', summary: 'Looked.', decisions: [], open_questions: [] }, namespace: OURS,
    }]),
    'long answer': () => [{ say: 'First this. ' }, { sayForever: 'This will never ' }],
    'may I': () => (results.length > 0 ? [{ say: 'That is done.' }] : [askFor('something')]),
    'which model': () => [{ say: `This is ${name} at ${effort}.` }],
    'the sessions': () => (results.length > 0 ? [{ say: 'I see them.' }] : [{ call: 'list_sessions', args: {}, namespace: OURS }]),
    'start another': () => (results.length > 0 ? [{ say: said }] : [{ call: 'spawn_session', args: { prompt: 'I am the child' }, namespace: OURS }]),
    'a subagent': () => (results.length === 0
      ? [{ call: 'spawn_agent', namespace: 'collaboration', args: { task_name: 'reader', message: 'Keep a note', fork_turns: 'none' } }]
      : results.length === 1 ? [{ call: 'wait_agent', namespace: 'collaboration', args: { timeout_ms: 20_000 } }] : [{ say: 'It is back.' }]),
    'where am I': () => (results.length > 0 ? [{ say: said }] : [{ call: 'exec_command', args: { cmd: 'pwd' } }]),
    'a file': () => (results.length > 0 ? [{ say: 'Written.' }] : [{ patch: '*** Begin Patch\n*** Add File: new.txt\n+new\n*** End Patch' }]),
  };
  const word = Object.keys(does).find((w) => user.includes(w));
  return word === undefined ? [{ say: `You said: ${user}` }] : does[word]();
};

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => { probe.listen(0, '127.0.0.1', resolve); });
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => { probe.close(resolve); });
  return port;
}

async function until<T>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
  const late = Date.now() + GIVE_UP_AFTER_MS;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > late) throw new Error(`gave up waiting for ${what}`);
    await pause(LOOK_EVERY_MS);
  }
}

function check(what: string, ok: boolean, got?: unknown): void {
  if (!ok) throw new Error(`${what}: not so${got === undefined ? '' : `; got ${JSON.stringify(got, null, 1)}`}`);
  console.log(`  ✓ ${what}`);
}

type Event = Record<string, any>;

/** The server, as a client has it. */
class Orbital {
  private child: ChildProcess | null = null;
  private socket: WebSocket | null = null;
  readonly events: Event[] = [];
  /** All it wrote. */
  output = '';

  constructor(private readonly port: number, private readonly env: NodeJS.ProcessEnv, private readonly dataDir: string) {}

  async start(): Promise<void> {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: SERVER_DIR, env: { ...this.env, ORBITAL_PORT: String(this.port) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => { this.output += chunk.toString('utf8'); });
    await until('the server', () => {
      if (child.exitCode !== null) throw new Error('the server went away');
      return this.call('GET', '/api/health').then(({ status }) => status === 200, () => false);
    });
    const socket = new WebSocket(`ws://127.0.0.1:${this.port}/ws`, { headers: { authorization: this.auth() } });
    socket.on('message', (raw) => { this.events.push(JSON.parse((raw as Buffer).toString('utf8')) as Event); });
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    this.socket = socket;
    this.follow('sessions');
  }

  async stop(): Promise<void> {
    const { child } = this;
    if (!child) return;
    this.child = null;
    this.socket?.terminate();
    const gone = new Promise((resolve) => { child.once('exit', resolve); });
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await gone;
    }
  }

  private auth = () => `Bearer ${readFileSync(join(this.dataDir, API_TOKEN_FILE), 'utf8').trim()}`;

  follow(topic: string): void {
    this.socket!.send(JSON.stringify({ type: 'subscribe', topic }));
  }

  async call(method: string, path: string, body?: object): Promise<{ status: number; body: any }> {
    const res = await fetch(`http://127.0.0.1:${this.port}${path}`, {
      method,
      headers: { authorization: this.auth(), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  }

  /** The same, where anything but a yes is a failure. */
  async ok(method: string, path: string, body?: object): Promise<any> {
    const res = await this.call(method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path} answered ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  }
}

/** One session, as a client with its panel open has it. */
class Session {
  private seen: number;

  constructor(private readonly orbital: Orbital, readonly id: string) {
    this.seen = orbital.events.length;
    orbital.follow(`session:${id}`);
  }

  private path = (rest = '') => `/api/sessions/${this.id}${rest}`;
  shape = async () => (await this.orbital.ok('GET', this.path())).session as Record<string, any>;
  send = (text: string) => this.orbital.ok('POST', this.path('/messages'), { text });
  post = (rest: string, body: object = {}) => this.orbital.ok('POST', this.path(rest), body);
  refused = (method: string, rest: string, body?: object) => this.orbital.call(method, this.path(rest), body);
  get = (rest: string) => this.orbital.ok('GET', this.path(rest));

  /** The first event since the last one waited for that `is` it. */
  async event(what: string, is: (event: Event) => boolean): Promise<Event> {
    return until(what, () => {
      const at = this.orbital.events.findIndex((e, i) => i >= this.seen && e.topic === `session:${this.id}` && is(e));
      if (at === -1) return undefined;
      this.seen = at + 1;
      return this.orbital.events[at];
    });
  }

  turnEnd = () => this.event('the end of the turn', (e) => e.event === 'turn_result');
  settled = () => until('the session to settle', async () => (await this.shape()).status === 'needs_input');
  decision = async () => (await this.event('a question', (e) => e.event === 'decision_pending' && e.decision)).decision as Record<string, any>;
  answer = (id: string, answer: object) => this.post(`/decision/${id}`, answer);

  /** The user's messages as they were shown when they were sent. */
  sent = () => this.orbital.events
    .filter((e) => e.topic === `session:${this.id}` && e.event === 'message' && e.message.id.startsWith('sent:')).map((e) => e.message as ChatMessage);

  /** The rows that came live, each as it last was. */
  live(): ChatMessage[] {
    const rows = new Map<string, ChatMessage>();
    for (const e of this.orbital.events) {
      if (e.topic === `session:${this.id}` && e.event === 'message' && !e.message.id.startsWith('sent:')) rows.set(e.message.id, e.message);
    }
    return [...rows.values()];
  }

  /** The conversation from the newest page back to its start, `limit` rows at a time. */
  async pages(limit: number): Promise<ChatMessage[]> {
    let all: ChatMessage[] = [];
    for (;;) {
      const { messages } = await this.get(`/messages?limit=${limit}${all.length ? `&before=${encodeURIComponent(all[0].id)}` : ''}`) as { messages: ChatMessage[] };
      if (messages.length === 0) return all;
      all = [...messages, ...all];
    }
  }
}

/** A program of the user's own that works in the same Codex directory, as an editor does. */
async function anotherProgram(path: string, env: NodeJS.ProcessEnv, cwd: string) {
  const { rpc, server } = connect(startAppServer({ path, env }), { notification: () => {}, request: () => null });
  const ask = async (method: string, params: object) => await rpc.call(method, params) as Event;
  await ask('initialize', { clientInfo: { name: 'an-editor', title: 'An editor', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } });
  rpc.notify('initialized');
  const threadId = (await ask('thread/start', { cwd })).thread.id as string;
  return {
    threadId,
    say: async (text: string) => (await ask('turn/start', { threadId, input: [{ type: 'text', text, text_elements: [] }] })).turn.id as string,
    interrupt: (turnId: string) => ask('turn/interrupt', { threadId, turnId }),
    close: async () => { server.end(); await server.exited; },
  };
}

const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id);
const textOf = (rows: readonly ChatMessage[]) => rows.map((row) => row.text ?? '').join('\n');

async function walk(orbital: Orbital, folder: { work: string; codex: string; claudeCalls: string; codexHome: string; second: string; env: NodeJS.ProcessEnv }, account: AccountServer): Promise<void> {
  const providers = async (refresh = false) => (await orbital.ok('GET', `/api/providers${refresh ? '?refresh=1' : ''}`)).providers as ApiProvider[];
  const codex = async () => (await providers()).find(({ id }) => id === 'codex')!;
  const launch = (body: object) => orbital.call('POST', '/api/sessions', { cwd: folder.work, provider: 'codex', ...body });

  console.log('Switched off');
  check('it says so', (await codex()).status === 'off');
  const off = await launch({ prompt: 'hello' });
  check('a launch is refused by the name of the switch', off.status === 422 && /Experimental/.test(off.body.message), off);
  await orbital.ok('PATCH', '/api/settings', { [CODEX_PATH_KEY]: join(folder.work, 'no-codex'), [CODEX_ENABLED_KEY]: 'true', [SESSION_NOTES_ENABLED_KEY]: 'true', harness_enabled: 'true' });
  check('a path to nothing is not found', (await codex()).status === 'not_found');
  await orbital.ok('PATCH', '/api/settings', { [CODEX_PATH_KEY]: folder.codex });
  const ready = await until('Codex to be ready', async () => { const c = await codex(); return c.status !== 'checking' && c; });
  check('it is ready, with models and modes', ready.status === 'ready' && ready.models!.length > 0 && ready.modes.list.length > 0, ready);
  check('and says which Codex it found', /^\d+\.\d+\.\d+$/.test(ready.program?.version ?? '') && existsSync(ready.program!.path) && !!ready.lowestVersion, ready);

  console.log('A launch');
  const [first] = ready.models!;
  // Not the default, and one the model is told of as it is: Codex keeps some to itself.
  const effort = 'high';
  check('a model it lacks is refused', (await launch({ prompt: 'hello', model: 'opus' })).body.error === 'unknown_model');
  const started = await launch({ prompt: 'which model is this?', model: first.id, effort });
  check('it starts', started.status === 201, started);
  const session = new Session(orbital, started.body.sessionId);
  await session.settled();
  const shape = await session.shape();
  check('the row has its provider, model, effort and title', shape.provider === 'codex' && shape.model === first.id && shape.effort === effort
    && shape.title === 'which model is this?', shape);
  const answered = await session.pages(100);
  check('the model was asked with them', textOf(answered).includes(`This is ${first.id} at ${effort}.`), answered);
  check('its answer says which model it is of', answered.some(({ role, model: of }) => role === 'assistant' && of === first.id)
    && session.live().every(({ role, model: of }) => role !== 'assistant' || of === first.id), answered);
  check('it is on the map', (await orbital.ok('GET', '/api/sessions')).sessions.some((s: { id: string }) => s.id === session.id));

  console.log('Turns');
  await session.send('may I?');
  let asked = await session.decision();
  check('the question names the command', JSON.stringify(asked).includes('echo something'), asked);
  await session.answer(asked.id, { approved: true });
  await session.turnEnd();
  await session.settled();
  await session.send('may I again?');
  asked = await session.decision();
  await session.answer(asked.id, { approved: false, message: 'Not now.' });
  await session.turnEnd();
  await session.settled();
  await session.send('write a file');
  await session.turnEnd();
  check('the file is there', existsSync(join(folder.work, 'new.txt')));
  await session.settled();
  await session.send('a long answer');
  await session.event('the answer to stream', (e) => e.event === 'delta');
  const midTurn = await session.get('/messages');
  check('a reload during a turn has the message it runs on', textOf(midTurn.messages).includes('a long answer'), midTurn);
  await session.send('and this into it');
  await session.event('the message in the turn', (e) => e.event === 'message' && e.message.text?.includes('You said: and this into it'));
  await session.settled();
  check('a message sent into a turn is in the conversation once',
    (await session.pages(100)).filter((row) => row.role === 'user' && row.text === 'and this into it').length === 1);
  check('and no longer waits', (await session.get('/messages')).queued.length === 0);
  await session.send('a long answer again');
  await session.event('the answer to stream', (e) => e.event === 'delta');
  await session.post('/interrupt');
  await session.settled();

  console.log('Orbital\'s tools');
  await session.send('list the sessions');
  await session.turnEnd();
  await session.settled();
  const listed = (await session.pages(100)).filter((row) => row.toolName === 'mcp__orbital__list_sessions');
  check('a session calls them, beside a server of the user\'s own called orbital', listed.length === 1, listed);
  check('and is answered', textOf(await session.pages(100)).includes(session.id));
  await session.send('ask a subagent');
  await until('the subagent to be answered', async () => {
    const { pendingDecision: open, status } = await session.shape();
    if (open) await session.answer(open.id, { approved: true });
    return !open && status === 'needs_input';
  });
  const spawned = (await session.pages(100)).find((row) => row.toolName === 'spawn_agent')!;
  const agents = (await session.get(`/subagents/${spawned.toolUseId}/messages`)).messages as ChatMessage[];
  check('a subagent is refused what is the main session\'s alone', textOf(agents).includes('The note tools are for the main session only'), agents);
  check('and nothing came of its call', (await session.get('/notes')).notes.length === 0);
  await session.send('start another');
  asked = await session.decision();
  await session.answer(asked.id, { approved: true });
  await session.turnEnd();
  await session.settled();
  const child = (await orbital.ok('GET', '/api/sessions')).sessions.find((s: { title: string }) => s.title === 'I am the child');
  check('a session it starts is a Codex session of its model and effort', child?.provider === 'codex' && child.model === first.id && child.effort === effort, child);
  const begun = (await session.pages(100)).find((row) => row.action?.kind === 'sessionMessage');
  check('the call is a message to another session', begun?.toolName === 'mcp__orbital__spawn_session', begun);
  const firstWords = async () => (await orbital.ok('GET', `/api/sessions/${child.id}/messages`) as { messages: ChatMessage[] })
    .messages.find((row) => row.role === 'user');
  const begunWith = await until('the child to have its first message', firstWords);
  check('and what it says there is its own, not the user\'s', begunWith.fromSession?.id === session.id, begunWith);

  console.log('The conversation');
  const pages = await session.pages(100);
  check('page by page it is the same as at once', isDeepStrictEqual(idsOf(await session.pages(3)), idsOf(pages)));
  check('no row twice', new Set(idsOf(pages)).size === pages.length);
  const held = new Set(idsOf(pages));
  const lost = session.live().filter((row) => row.role !== 'notice' && !row.cutOff && !held.has(row.id));
  // Codex writes down nothing of an answer that was cut off.
  check('every row that came live is in it under the same id', lost.length === 0, lost);
  const stats = await session.shape();
  const uuids = new Set(pages.map(({ uuid }) => uuid));
  check('and every message that was sent', session.sent().length > 0 && session.sent().every(({ uuid }) => uuids.has(uuid)), session.sent());
  check('the row counts its messages and knows when it last spoke', stats.messageCount >= pages.filter(({ role }) => role === 'user' || role === 'assistant').length && stats.lastAt >= shape.lastAt, stats);

  console.log('What reads all of it');
  for (const rest of ['/media?views=1', '/walkthrough', '/walkthrough/summary', '/progress-calls', '/harness', '/notes', '/mcp', '/context-report']) {
    const res = await session.refused('GET', rest);
    check(`${rest} answers`, res.status === 200, res);
  }
  const cost = await orbital.call('GET', `/api/stats/sessions/${session.id}`);
  check('its stats have its turns, its time and an estimated cost',
    cost.body.session.turns > 5 && cost.body.rollup.apiMs > 0 && cost.body.rollup.toolCalls > 0 && cost.body.cost.known && cost.body.cost.estimated && cost.body.cost.total > 0, cost);
  const timeline = await orbital.ok('GET', `/api/stats/sessions/${session.id}?timeline=1`) as { messages: { cost: number; turns: unknown[] }[]; offMessageCost: number };
  const added = timeline.messages.reduce((sum, message) => sum + message.cost, timeline.offMessageCost);
  check('so has each of its messages, and together they cost what the session did', timeline.messages.length > 5
    && timeline.messages[0].cost > 0 && timeline.messages[0].turns.length > 0 && Math.abs(added - cost.body.cost.total) < 1e-9, { timeline, total: cost.body.cost.total });
  const { byProvider, totals } = await orbital.ok('GET', '/api/stats/overview?provider=codex');
  const all = byProvider.find((it: { provider: string }) => it.provider === 'codex');
  check('and are in those of all, by provider', all?.name === 'Codex' && all.tokens > 0 && all.cost >= cost.body.cost.total && all.cost === totals.costTotal, { all, totals });
  check('the context of a model it ran on is known', (await codex()).models!.find(({ id }) => id === first.id)!.contextWindow! > 0, await codex());

  console.log('Orbital\'s own questions');
  const renamed = await session.post('/retitle');
  check('its name comes from its own model', renamed.title === 'A fitting name', renamed);
  const before = idsOf(await session.pages(100));
  const narrated = await session.post('/walkthrough/narrate');
  await until('the narration', async () => !(await session.get('/walkthrough')).narrationPending);
  check('and so does the story of its changes, with nothing added to it', narrated.ok && isDeepStrictEqual(idsOf(await session.pages(100)), before));

  console.log('Asleep, restarted and going on');
  await session.post('/end');
  check('ended, it is still read', isDeepStrictEqual(idsOf(await session.pages(100)), idsOf(pages)));
  await orbital.stop();
  orbital.events.length = 0;
  await orbital.start();
  const again = new Session(orbital, session.id);
  const read = await again.pages(100);
  check('after a restart it is the same', isDeepStrictEqual(read, pages), read.flatMap((row, i) => (isDeepStrictEqual(row, pages[i]) ? [] : [row, pages[i]])));
  const told = await firstWords();
  check('and so is who spoke in the one it started', told?.fromSession?.id === session.id, told);
  await again.send('are you there?');
  await again.settled();
  const after = await again.pages(100);
  check('the answers still say their model', after.every(({ role, model: of }) => role !== 'assistant' || of), after);
  check('it goes on in the same conversation', isDeepStrictEqual(idsOf(after.slice(0, pages.length)), idsOf(pages))
    && textOf(after.slice(pages.length)).includes('You said: are you there?'), after.slice(pages.length));
  check('every row that came live is in it', again.live().every((row) => row.role === 'notice' || idsOf(after).includes(row.id)));
  const fresh = await again.post('/clear', { startNew: true });
  const second = new Session(orbital, fresh.sessionId);
  await second.send('which model is this?');
  await second.settled();
  const cleared = await second.shape();
  check('a clear starts an empty one on the same model and effort, named by its first message', cleared.model === first.id && cleared.effort === effort
    && cleared.title === 'which model is this?' && (await second.pages(100)).length === 2, cleared);

  const next = (await codex()).models!.find(({ id }) => id !== first.id)!;
  await second.post('/model', { model: next.id });
  await second.send('and which model now?');
  await second.settled();
  const switched = (await second.pages(100)).filter(({ role }) => role === 'assistant').map(({ model: of }) => of);
  check('a switch of the model shows on the answers', isDeepStrictEqual(switched, [first.id, next.id]), switched);

  console.log('Taken back, and forked from a message');
  const back = new Session(orbital, (await launch({ prompt: 'one' })).body.sessionId);
  await back.settled();
  for (const text of ['two', 'three']) {
    await back.send(text);
    await back.turnEnd();
    await back.settled();
  }
  const long = await back.pages(100);
  const [oneOfIt, twoOfIt, threeOfIt] = long.filter((row) => row.role === 'user');
  check('all but the first message can be picked', !oneOfIt.rewindable && !!twoOfIt.rewindable && !!threeOfIt.rewindable, long);
  check('the first is refused', (await back.refused('POST', '/rewind', { uuid: oneOfIt.uuid, hiddenCount: 1 })).body.error === 'not_rewindable');
  const wanted = await back.post('/rewind', { uuid: twoOfIt.uuid, hiddenCount: 4, draft: 'half a thought' });
  check('a pick gives the text back and cuts what is shown', wanted.text === 'two' && isDeepStrictEqual(idsOf(await back.pages(1)), idsOf(long.slice(0, 2))), wanted);
  const undone = await back.refused('DELETE', '/rewind');
  check('undone, all of it is back', undone.body.draft === 'half a thought' && isDeepStrictEqual(idsOf(await back.pages(100)), idsOf(long)), undone);
  await orbital.ok('PATCH', '/api/settings', { fork_enabled: 'true' });
  const branch = new Session(orbital, (await back.post('/fork', { mode: 'fork', before: threeOfIt.uuid, note: 'the other way' })).sessionId);
  await branch.settled();
  const branched = textOf(await branch.pages(100));
  check('a fork from a message has what came before it', branched.includes('You said: two') && !branched.includes('three') && branched.includes('the other way'), branched);
  check('and the original is as it was', isDeepStrictEqual(idsOf(await back.pages(100)), idsOf(long)));
  await back.post('/rewind', { uuid: threeOfIt.uuid, hiddenCount: 2 });
  check('the newest is picked', (await back.shape()).rewindPending !== null, await back.shape());
  await back.send('three, differently');
  await back.settled();
  const retold = await back.pages(100);
  check('sent, it goes on from there behind a divider', isDeepStrictEqual(
    retold.map((row) => (row.role === 'rewind' ? row.rewind!.hiddenCount : row.text)),
    ['one', 'You said: one', 'two', 'You said: two', 2, 'three, differently', 'You said: three, differently'],
  ), retold);
  check('page by page as well', isDeepStrictEqual(idsOf(await back.pages(2)), idsOf(retold)), await back.pages(2));
  const handoff = new Session(orbital, (await back.post('/fork', { mode: 'handoff' })).sessionId);
  await handoff.settled();
  check('a handoff is written by its own model, from a copy', (await handoff.shape()).provider === 'codex' && (await back.shape()).status === 'ended'
    && isDeepStrictEqual(idsOf(await back.pages(100)), idsOf(retold)), await handoff.shape());

  console.log('A worktree, a harness and a move');
  const made = await launch({ prompt: 'where am I?', worktree: { base: 'main' } });
  check('it starts in a worktree', made.status === 201, made);
  const inTree = new Session(orbital, made.body.sessionId);
  const tree = await until('the worktree', async () => { const s = await inTree.shape(); return s.status === 'needs_input' && s; });
  check('named by its own model, and works there', tree.title === 'Where it is' && tree.workingDir !== folder.work && textOf(await inTree.pages(100)).includes(tree.workingDir), tree);
  const step = { id: 'look', title: 'Look', instructions: 'Tick it at once.', doneWhen: 'It is ticked.', mode: 'auto' };
  const template = await orbital.ok('POST', '/api/harness/templates', { name: 'One step', tags: [], inputs: [], steps: [step], options: { commitPerStep: false } });
  const followed = await launch({ prompt: '', harness: { templateId: template.id, inputs: {} } });
  check('a session starts on a harness', followed.status === 201, followed);
  const harnessed = new Session(orbital, followed.body.sessionId);
  const ticked = await until('the step to be ticked', async () => {
    const { harness } = await harnessed.get('/harness');
    return harness?.state[0].status === 'done' && harness;
  });
  await harnessed.settled();
  check('its step is ticked, and the harness names it', ticked.state.length === 1 && (await harnessed.shape()).title.includes('One step'), await harnessed.shape());
  const elsewhere = join(folder.work, 'elsewhere');
  mkdirSync(elsewhere);
  const moved = await harnessed.refused('POST', '/move', { to: elsewhere });
  check('it moves to another folder', moved.status === 200, moved);
  await harnessed.send('where am I?');
  await harnessed.settled();
  const there = await harnessed.pages(100);
  check('and goes on there in the same conversation', textOf(there).includes('Ticked.') && textOf(there).includes(elsewhere), there);

  console.log('A session of another program');
  const editor = await anotherProgram(folder.codex, codexEnv(folder.env, folder.codexHome), folder.work);
  const theirTurn = await editor.say('a long answer');
  const listedAs = async () => ((await orbital.ok('GET', '/api/sessions?limit=200')).sessions as Record<string, any>[]).find(({ id }) => id === editor.threadId);
  const outside = await until('it to be seen at work', async () => { const row = await listedAs(); return row?.status === 'working' && row; });
  check('it is on the map, as one of a terminal', outside.source === 'terminal' && outside.provider === 'codex' && outside.title === 'a long answer' && outside.cwd === folder.work, outside);
  const theirs = new Session(orbital, editor.threadId);
  check('nothing can be sent to it', (await theirs.refused('POST', '/messages', { text: 'mine' })).status === 409);
  await editor.interrupt(theirTurn);
  await until('it to be idle', async () => (await theirs.shape()).status === 'idle');
  check('it can be read', textOf(await theirs.pages(100)).includes('a long answer'), await theirs.pages(100));
  const early = await theirs.refused('POST', '/take-over');
  check('it is not taken while it is open there', early.status === 409 && early.body.error === 'still_open', early);
  await editor.close();
  const taken = await theirs.refused('POST', '/take-over');
  check('closed there, it is taken over', taken.status === 200 && (await theirs.shape()).source === 'web', taken);
  await theirs.send('and now here');
  await theirs.settled();
  const goneOn = textOf(await theirs.pages(100));
  check('and goes on in the same conversation', goneOn.includes('a long answer') && goneOn.includes('You said: and now here'), goneOn);
  check('it is there once', ((await orbital.ok('GET', '/api/sessions?limit=200')).sessions as Record<string, any>[]).filter(({ title }) => title === 'a long answer').length === 1);

  console.log('A second profile, and its account');
  const profiles = async () => ((await orbital.ok('GET', '/api/claude-dirs')).claudeDirs as Record<string, any>[]).filter(({ provider }) => provider === 'codex');
  const [own, ...others] = await profiles();
  check('there is one from the start, and the sessions are in it', own.isDefault && own.path === folder.codexHome && others.length === 0
    && (await session.shape()).claudeDirId === own.id, own);
  const { claudeDir: profile } = await orbital.ok('POST', '/api/claude-dirs', { name: 'Work', path: folder.second, provider: 'codex' });
  const login = () => orbital.ok('GET', `/api/claude-dirs/${profile.id}/login`);
  const nobody = await until('its account to be read', async () => { const state = await login(); return state.account.read && state; });
  check('nobody is logged in there', !nobody.account.loggedIn && nobody.account.needed, nobody);
  const running = async (body: object) => {
    await orbital.ok('POST', `/api/claude-dirs/${profile.id}/login`, { kind: 'claude', ...body });
    return until('the page to log in at', async () => { const { claude } = (await login()).runs; return (claude?.url || claude?.userCode) && claude; });
  };
  const loggedIn = (email: string) => until(`${email} to be logged in`, async () => { const state = await login(); return state.account.email === email && state; });
  await account.browse((await running({})).url);
  const somebody = await loggedIn('someone@example.com');
  check('it is logged in to in the browser', somebody.account.loggedIn && somebody.account.plan !== null, somebody);
  const limits = await until('its limits', async () => {
    const found = ((await orbital.ok('GET', '/api/limits')).dirs as Record<string, any>[]).find(({ id }) => id === profile.id);
    return found?.windows?.length > 0 && found;
  });
  check('it has the limits of its plan', limits.provider === 'codex' && limits.windows.some((it: { kind: string; percent: number }) => it.kind === 'five_hour' && it.percent === 42), limits);
  const working = new Session(orbital, (await launch({ prompt: 'which model is this?', claudeDirId: profile.id })).body.sessionId);
  await working.settled();
  check('a session starts in it and runs on its account', (await working.shape()).claudeDirId === profile.id && textOf(await working.pages(100)).includes('This is '), await working.pages(100));
  account.as('another@example.com');
  const byCode = await running({ elsewhere: true });
  check('on another device it is a code', byCode.userCode === 'ABCD-1234', byCode);
  await loggedIn('another@example.com');
  check('which switches the account', true);
  await orbital.ok('POST', `/api/claude-dirs/${profile.id}/logout`);
  check('and it is logged out of', !(await login()).account.loggedIn, await login());

  console.log('Switched off again');
  await orbital.ok('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'false' });
  const shownNow = async () => ((await orbital.ok('GET', '/api/sessions?limit=200')).sessions as { id: string }[]).map(({ id }) => id);
  check('its sessions are listed nowhere', (await shownNow()).length === 0, await shownNow());
  const refused = await second.refused('POST', '/messages', { text: 'hello?' });
  check('a message is refused by the name of the switch', refused.status === 422 && /Experimental/.test(refused.body.message), refused);
  await orbital.ok('PATCH', '/api/settings', { [CODEX_ENABLED_KEY]: 'true' });
  check('and are back with the switch', (await shownNow()).includes(second.id), await shownNow());
  check('the one that ran still runs', (await second.shape()).status !== 'ended', await second.shape());
  check('with its conversation', isDeepStrictEqual(idsOf(await again.pages(100)), idsOf(after)));
  const errors = (await orbital.ok('GET', '/api/errors')).errors as unknown[];
  check('nothing was recorded as an error', errors.length === 0, errors);
  check('Claude was never asked for anything but its version',
    !existsSync(folder.claudeCalls) || readFileSync(folder.claudeCalls, 'utf8').split('\n').every((line) => line === '' || line === '--version'),
    existsSync(folder.claudeCalls) ? readFileSync(folder.claudeCalls, 'utf8') : '');
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { codex: { type: 'string' }, keep: { type: 'boolean' } } });
  const codex = findCodex({ override: values.codex });
  if (!codex) throw new Error('no codex to use; say where one is with --codex');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-end-to-end-')));
  const dir = (name: string) => { const path = join(root, name); mkdirSync(path, { mode: 0o700 }); return path; };
  const [home, dataDir, claudeDir, codexHome, work] = ['home', 'data', 'claude', 'codex', 'work'].map(dir);
  const second = dir('codex-second');
  const made = await startModel(model);
  const account = await startAccount();
  writeFileSync(join(second, 'config.toml'), configFor(made.port, account.origin));
  // A server of the user's own under the name Orbital's has everywhere else, and nothing Codex would fetch.
  writeFileSync(join(codexHome, 'config.toml'), `${configFor(made.port).replace('plugins = false\n', 'plugins = false\nremote_plugin = false\napps = false\n')}\n[mcp_servers.orbital]\nurl = "http://127.0.0.1:${made.port}/mcp"\n`);
  // A repository, for a worktree to be made of.
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Nobody', '-c', 'user.email=nobody@localhost', ...args], { cwd: work, stdio: 'ignore' });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'Begin');
  const claudeCalls = join(root, 'claude-calls');
  const claude = join(root, 'claude-stand-in');
  writeFileSync(claude, `#!/bin/sh\necho "$@" >> '${claudeCalls}'\necho '0.0.0'\n[ "$1" = --version ]\n`);
  chmodSync(claude, 0o755);
  const db = openDb(join(dataDir, 'index.db'));
  db.insert(settings).values({ key: 'claude_executable_path', value: claude }).onConflictDoUpdate({ target: settings.key, set: { value: claude } }).run();
  db.$client.close();
  const env = {
    ...codexEnv(process.env, codexHome), HOME: home, MADE_UP_KEY: 'none', ...NO_NETWORK, ...accountEnv(account.origin),
    ORBITAL_DATA_DIR: dataDir, ORBITAL_CLAUDE_DIR: claudeDir,
    // Claude's own limits are not asked for then: whatever calls it would be something of Codex's.
    ORBITAL_USE_API_KEY: '1', ANTHROPIC_API_KEY: 'made-up',
    // The server goes with this process, however it ends.
    ORBITAL_PARENT_PID: String(process.pid),
  };
  const orbital = new Orbital(await freePort(), env, dataDir);
  try {
    await orbital.start();
    await walk(orbital, { work, codex, claudeCalls, codexHome, second, env }, account);
    console.log('All of it holds.');
  } catch (error) {
    console.error(`--- what the server wrote\n${orbital.output}\n---`);
    throw error;
  } finally {
    await orbital.stop();
    made.close();
    account.close();
    if (values.keep) console.log(`kept ${root}`);
    else rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
