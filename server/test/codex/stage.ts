import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Hub } from '../../src/api/hub.js';
import type { ImageStore } from '../../src/images/store.js';
import { CodexDriver } from '../../src/providers/codex/driver.js';
import type { StartAppServer } from '../../src/providers/codex/process.js';
import type { UsageSource } from '../../src/providers/codex/usage.js';
import type { IssueToolServer } from '../../src/providers/toolServer.js';
import type { HelperQuery, ResponseUsage, RewindPlace } from '../../src/providers/types.js';
import { Runner, type PendingDecision } from '../../src/runner/runner.js';
import { readOutputTail } from '../../src/files/taskOutput.js';
import { BackgroundTaskStore } from '../../src/transcript/backgroundTasks.js';
import { SubagentStore } from '../../src/transcript/subagents.js';
import type { SessionStatus } from '../../src/types.js';
import { shownArgs, type OutputLog } from '../recordings/output.js';
import { tick, type Wait } from '../recordings/stage.js';
import { PNG, type Model } from './model.js';

/**
 * The stage a Codex scenario plays on: a Runner with the Codex driver, and
 * everything it puts out logged. The recorder and the replay build the same
 * one and differ only in the Codex behind it.
 */

/** Where Codex is, real or replayed. */
export interface CodexSide {
  startAppServer(): StartAppServer;
  issueToolServer: IssueToolServer;
  usage: UsageSource;
  /** Resolves when the scenario may do `what`. `unheard`: nothing of it reaches Codex. */
  ready(what: string, unheard: boolean): Promise<void>;
  until<T>(wait: Wait<T>): Promise<T>;
  /** Takes the process down from outside. */
  crash(): void;
  /** Finishes a login in the browser. */
  browse(authUrl: string): Promise<void>;
  /** Whose the next login is, and whether the one there is can be renewed. */
  accountIs(does: { as?: string; renews?: boolean }): void;
}

export interface Scenario {
  name: string;
  /** Files the project folder holds at the start. */
  files?: Record<string, string>;
  /** Lines at the top of Codex's configuration. */
  config?: string;
  /** Skills the user has: a `SKILL.md` by its name. */
  skills?: Record<string, string>;
  /** The user has MCP servers of their own (`usersMcpServers`). */
  mcpServers?: boolean;
  /** Codex works with an account, made up and not logged in, and not with a model of its own. */
  account?: boolean;
  /** Hooks the user has and trusts: a command by its event. */
  hooks?: Record<string, string>;
  model: Model;
  run(stage: Stage): Promise<void>;
}

/** Of the form the cleaner gives ids, and higher than any it hands out. */
const SESSION_ID = '00000000-0000-4000-8000-000000999999';
const COPY_ID = '00000000-0000-4000-8000-000000999998';

const PICTURE = { ref: 'picture.png', w: 1, h: 1, bytes: 70 };

/** Keeps nothing: every image is the one there is. */
const images = {
  put: () => PICTURE, read: () => ({ mediaType: 'image/png', base64: PNG }), entry: () => PICTURE,
} as unknown as ImageStore;

type RunnerDeps = ConstructorParameters<typeof Runner>[0];
type Callbacks = Required<Pick<RunnerDeps, Extract<keyof RunnerDeps, `on${string}`>>>;

export class Stage {
  readonly runner: Runner;
  readonly driver: CodexDriver;
  id = SESSION_ID;
  private readonly outputDir = mkdtempSync(join(tmpdir(), 'codex-outputs-'));
  /** What the server keeps of both, which says whether the session still works. */
  private readonly agents = new SubagentStore();
  private readonly tasks = new BackgroundTaskStore();
  private threadId: string | undefined;
  private mode = ':workspace';
  /** What the session told of that its answers took. */
  private readonly taken: ResponseUsage[] = [];
  /** How far each kind of wait has looked into the log. */
  private readonly seen = new Map<string, number>();

  constructor(private readonly codex: CodexSide, private readonly log: OutputLog, private readonly cwd: string) {
    const hub = new Hub();
    hub.onPublish((topic, payload) => log.push({ hub: topic, payload }));
    const logged = (name: string) => (...args: unknown[]): void => { log.push({ callback: name, args: shownArgs(args) }); };
    const callbacks: Callbacks = {
      onStatus: logged('onStatus'), onOwnership: logged('onOwnership'), onTurnUsage: logged('onTurnUsage'),
      onUsage: (sessionId, responses) => {
        this.taken.push(...responses);
        logged('onUsage')(sessionId, responses);
      },
      onContextUsed: logged('onContextUsed'), onCompactWindow: logged('onCompactWindow'), onInit: logged('onInit'), onEntries: logged('onEntries'),
      onTaskEvent: (sessionId, event) => {
        this.agents.feedTask(sessionId, event);
        this.tasks.feedTask(sessionId, event, (id) => this.runner.launchingCall(sessionId, id));
        logged('onTaskEvent')(sessionId, event);
      }, onToolUse: logged('onToolUse'), onTaskOutputPath: logged('onTaskOutputPath'),
      onTurnBoundary: logged('onTurnBoundary'), onDecision: logged('onDecision'), onRateLimit: logged('onRateLimit'),
      onLimitHit: logged('onLimitHit'), onTurnEnd: logged('onTurnEnd'), onPermissionMode: logged('onPermissionMode'),
      onPermissionWait: logged('onPermissionWait'), onError: logged('onError'), onCompaction: logged('onCompaction'),
      onProviderSession: (sessionId, threadId) => {
        this.threadId = threadId;
        logged('onProviderSession')(sessionId, threadId);
      },
    };
    this.driver = new CodexDriver({ startAppServer: () => codex.startAppServer(), images, outputDir: this.outputDir, usage: codex.usage });
    this.runner = new Runner({
      ...callbacks, hub, images, drivers: [this.driver], newSessionId: () => this.id, cwdOf: () => cwd,
      hasLiveBackgroundWork: (id) => this.agents.running(id).length > 0 || this.tasks.awaited(id).length > 0,
      keepsAwake: (id) => this.tasks.kept(id).length > 0,
      folderExists: () => true, issueToolServer: codex.issueToolServer, appendix: () => 'Orbital shows this session.',
    });
    this.runner.sessionKeeper = { list: () => [], archive: () => Promise.resolve([]) };
  }

  /** One thing the scenario does, once Codex's side is ready for it. */
  private async act<T>(what: string, action: () => T | Promise<T>, { unheard = false } = {}): Promise<T> {
    await this.codex.ready(what, unheard);
    const result = await action();
    await tick();
    return result;
  }

  async start(prompt: string, { mode = ':workspace', model, effort, attachments }: {
    mode?: string; model?: string; effort?: string; attachments?: string[];
  } = {}): Promise<void> {
    this.mode = mode;
    await this.act(`start with "${prompt}"`, () =>
      this.runner.start({ provider: 'codex', cwd: this.cwd, prompt, permissionMode: mode, model, effort, attachments }));
  }

  send(text: string): Promise<unknown> {
    return this.act(`send "${text}"`, () => this.runner.send(this.id, text));
  }

  setModel(model: string, effort: string): Promise<void> {
    return this.act(`change to ${model}`, () => this.runner.setModel(this.id, model, effort));
  }

  setMode(mode: string): Promise<void> {
    this.mode = mode;
    return this.act(`change the mode to ${mode}`, () => this.runner.setPermissionMode(this.id, mode), { unheard: true });
  }

  /** For a session without a process: the next one starts in it. */
  setModeAsleep(mode: string): Promise<void> {
    this.mode = mode;
    return Promise.resolve();
  }

  /** Answers the questions on the card, by their text. */
  answerQuestions(answers: Record<string, string>): Promise<void> {
    return this.act(`answer ${JSON.stringify(answers)}`, () => {
      const pending = this.runner.pendingDecision(this.id);
      if (!pending || !this.runner.answerDecision(this.id, pending.id, answers)) throw new Error('no question took the answer');
    });
  }

  /** The background tasks as the user's list has them, and what the output view of each shows. */
  taskList(): Promise<void> {
    return this.act('look at the tasks', () => {
      const shown = this.tasks.all(this.id).map((task) => {
        const path = this.tasks.outputPath(this.id, task.id);
        return { ...task, output: path !== undefined ? readOutputTail(path)?.text : null };
      });
      this.log.push({ callback: 'tasks', args: shown });
    }, { unheard: true });
  }

  /** Stops the subagent or the command that runs. */
  stopTask(): Promise<void> {
    return this.act('stop what runs in the background', async () => {
      const [running] = [...this.agents.running(this.id), ...this.tasks.running(this.id)];
      if (!running || !await this.runner.stopTask(this.id, running.id)) throw new Error('nothing was stopped');
    });
  }

  /** Nothing runs in the background any more. */
  allEnded(): Promise<unknown> {
    return this.until({
      what: 'everything in the background to end',
      find: () => (this.agents.running(this.id).length + this.tasks.running(this.id).length === 0 ? { value: undefined, take: () => {} } : undefined),
    });
  }

  answer(verdict: { approved: boolean; message?: string; forSession?: boolean }): Promise<void> {
    return this.act(`answer ${JSON.stringify(verdict)}`, () => {
      const pending = this.runner.pendingDecision(this.id);
      if (!pending || !this.runner.answerDecision(this.id, pending.id, verdict)) throw new Error('no decision took the answer');
    });
  }

  interrupt(): Promise<void> {
    return this.act('interrupt', () => this.runner.interrupt(this.id));
  }

  async crash(): Promise<void> {
    await this.act('take the process down', () => this.codex.crash());
    await this.over();
  }

  stop(id = this.id): Promise<void> {
    return this.act('stop the session', () => this.runner.stopAndWait(id));
  }

  async resume(prompt: string): Promise<void> {
    await this.act(`resume with "${prompt}"`, () => this.runner.start({
      provider: 'codex', cwd: this.cwd, prompt, permissionMode: this.mode, resume: this.id, providerSessionId: this.threadId,
    }));
  }

  private get conversation() {
    return { sessionId: this.id, providerSessionId: this.threadId! };
  }

  /** Where the user message with this text is, as a rewind or a fork from it needs it; null where it cannot be picked. */
  place(text: string): Promise<RewindPlace | null> {
    return this.act(`find "${text}"`, async () => {
      let before: string | undefined;
      do {
        const page = await this.driver.history.page(this.conversation, { turns: 50, before });
        const row = page.rows.find((it) => it.role === 'user' && it.text === text);
        if (row) {
          const place = await this.driver.history.rewindPlace!(this.conversation, row.uuid!);
          if ((place !== null) !== (row.rewindable === true)) throw new Error(`"${text}" is marked as what it is not`);
          return place;
        }
        before = page.before ?? undefined;
      } while (before !== undefined);
      throw new Error(`no message "${text}"`);
    });
  }

  /** Goes on from before a place, in the session or in a copy of it, as the routes do. */
  async goOnFrom(place: RewindPlace | null, prompt: string, { copy = false, dropsTurn }: { copy?: boolean; dropsTurn?: string } = {}): Promise<void> {
    await this.act(`${copy ? 'copy it' : 'go back'} and say "${prompt}"`, async () => {
      const [from, providerSessionId] = [this.id, this.threadId];
      if (copy) this.id = COPY_ID;
      else await this.runner.stopAndWait(this.id);
      await this.runner.start({
        provider: 'codex', cwd: this.cwd, prompt, permissionMode: this.mode, resume: from, forkSession: copy, providerSessionId,
        ...(place ? { resumeSessionAt: place.at, resumeDropsTurn: dropsTurn } : {}),
        rewind: {
          started: () => { this.log.push({ callback: 'rewindStarted', args: [] }); },
          refused: (message) => { this.log.push({ callback: 'rewindRefused', args: [message] }); },
        },
      });
    });
  }

  /** Logs in, on this computer or with a code on another; `cancelled`: and thinks better of it. */
  async login({ as, elsewhere = false, cancelled = false }: { as?: string; elsewhere?: boolean; cancelled?: boolean } = {}): Promise<void> {
    await this.act(`log in${as !== undefined ? ` as ${as}` : ''}${elsewhere ? ' elsewhere' : ''}${cancelled ? ', and not' : ''}`, async () => {
      if (as !== undefined) this.codex.accountIs({ as });
      const { url, code, done, cancel } = await this.driver.account.login({ elsewhere });
      // The rest of the address is other on every run.
      this.log.push({ callback: 'loginPage', args: [new URL(url).pathname, code] });
      if (cancelled) cancel();
      else if (!elsewhere) await this.codex.browse(url);
      this.log.push({ callback: 'loggedIn', args: [await done] });
    });
  }

  loginLapses(): void {
    this.codex.accountIs({ renews: false });
  }

  loginRenews(): void {
    this.codex.accountIs({ renews: true });
  }

  logout(): Promise<void> {
    return this.act('log out', () => this.driver.account.logout());
  }

  /** Who is logged in, what is left of the plan, and whether a session can be started. */
  async account(): Promise<void> {
    await this.act('read the account', async () => {
      this.log.push({ callback: 'account', args: [await this.driver.account.read(), await this.driver.account.limits()] });
      const { status } = await this.driver.check();
      this.log.push({ callback: 'provider', args: [status] });
    });
  }

  async mcpServers(): Promise<void> {
    await this.act('list the MCP servers', async () => {
      const rows = await this.runner.mcpServers(this.id);
      this.log.push({ callback: 'mcpServers', args: [rows.sort((a, b) => a.name.localeCompare(b.name))] });
    });
  }

  switchMcpServer(name: string, on: boolean): Promise<void> {
    return this.act(`switch ${name} ${on ? 'on' : 'off'}`, () => this.runner.toggleMcpServer(this.id, name, on));
  }

  reconnectMcpServer(name: string): Promise<void> {
    return this.act(`reconnect ${name}`, () => this.runner.reconnectMcpServer(this.id, name));
  }

  async loginToMcpServer(name: string): Promise<void> {
    await this.act(`log in to ${name}`, async () => {
      const { authUrl } = await this.runner.mcpLogin(this.id, name);
      this.log.push({ callback: 'mcpLogin', args: [new URL(authUrl).pathname] });
    });
  }

  /** What `/` offers beside Codex's own skills, and what is known of the context. */
  async asked(): Promise<void> {
    await this.act('read the commands and the context', async () => {
      const commands = await this.runner.commands(this.id);
      this.log.push({ callback: 'commands', args: [commands?.filter(({ name }) => name === 'greet') ?? null] });
      this.log.push({ callback: 'context', args: [await this.runner.contextReport(this.id)] });
    });
  }

  /** Goes on with the conversation in another session, while this one may have it. */
  async takeOver(prompt: string): Promise<void> {
    await this.act(`take it over and say "${prompt}"`, async () => {
      this.id = COPY_ID;
      await this.runner.start({
        provider: 'codex', cwd: this.cwd, prompt, permissionMode: this.mode, resume: this.id, providerSessionId: this.threadId,
      });
    });
  }

  /** Asks something on Orbital's own account; `ofIt`: of a copy of the conversation. */
  async ask(query: HelperQuery, ofIt = false): Promise<void> {
    await this.act(`ask "${query.prompt}"`, async () => {
      const answer = await this.driver.helperQuery({ cwd: this.cwd, ...query, ...(ofIt ? { copyOf: this.threadId } : {}) });
      this.log.push({ callback: 'helper', args: [answer] });
    });
  }

  /** Everything told of so far has to be in what is read afterwards, as it was told. */
  async usage(): Promise<void> {
    await this.act('read what it took', async () => {
      const all = await this.driver.history.usage!(this.conversation);
      this.log.push({ callback: 'usage', args: [all] });
      if (this.taken.some((live) => !all?.some((it) => isDeepStrictEqual(it, live)))) throw new Error('what it took came out differently live');
    });
  }

  /** The session is over, whether it failed or was refused. */
  over(): Promise<unknown> {
    return this.until({
      what: 'the session to be let go',
      find: () => (!this.runner.active().includes(this.id) ? { value: undefined, take: () => {} } : undefined),
    });
  }

  /** Reads the conversation in pages and logs them, from whichever process has to be asked. */
  async history(turns = 50, until?: string): Promise<void> {
    await this.act('read the history', async () => {
      let before: string | undefined;
      do {
        const page = await this.driver.history.page(this.conversation, { turns, before, ...(before === undefined ? { until } : {}) });
        // The cursor is Codex's own affair, down to its spelling.
        this.log.push({ callback: 'history', args: [page.rows, page.before === null ? 'start' : 'more'] });
        before = page.before ?? undefined;
      } while (before !== undefined);
    });
  }

  /** Reads what Codex offers. */
  async offers(): Promise<void> {
    await this.act('read the models and the modes', async () => {
      this.log.push({ callback: 'check', args: [await this.driver.check()] });
      this.log.push({ callback: 'modes', args: [this.driver.modes] });
    });
  }

  dispose(): void {
    this.tasks.dispose();
    rmSync(this.outputDir, { recursive: true, force: true });
  }

  until<T>(wait: Wait<T>): Promise<T> {
    return this.codex.until(wait);
  }

  /** The next turn's end. */
  turnEnd(): Promise<unknown> {
    return this.next('turnEnd', 'the turn to end', (e) => 'callback' in e && e.callback === 'onTurnEnd');
  }

  status(status: SessionStatus): Promise<unknown> {
    return this.until({
      what: `the session to be ${status}`,
      find: () => (this.runner.status(this.id) === status ? { value: undefined, take: () => {} } : undefined),
    });
  }

  async decision(): Promise<PendingDecision> {
    const entry = await this.next('decision', 'a decision', (e) => 'hub' in e && e.payload.event === 'decision_pending');
    return (entry as { payload: any }).payload.decision as PendingDecision;
  }

  /** The first text of an answer still being written. */
  streaming(): Promise<unknown> {
    return this.next('streaming', 'an answer to be streaming', (e) =>
      'hub' in e && e.payload.event === 'delta' && e.payload.role === 'assistant');
  }

  /** The live row of a hook that runs. */
  hookShown(): Promise<unknown> {
    return this.next('hookShown', 'a hook to be shown', (e) => 'hub' in e && e.payload.event === 'live_notice' && e.payload.message !== null);
  }

  /** A row whose text has this in it. */
  row(text: string): Promise<unknown> {
    return this.next('row', `a row with "${text}"`, (e) =>
      'hub' in e && e.payload.event === 'message' && String(e.payload.message.text).includes(text));
  }

  /** A call to be on screen. */
  calls(toolName: string): Promise<unknown> {
    return this.next('calls', `a call of ${toolName}`, (e) =>
      'hub' in e && e.payload.event === 'message' && e.payload.message.role === 'tool_use' && e.payload.message.toolName === toolName);
  }

  private next(kind: string, what: string, matches: (e: OutputLog['entries'][number]) => boolean) {
    return this.until({
      what,
      find: () => {
        const { entries } = this.log;
        for (let i = this.seen.get(kind) ?? 0; i < entries.length; i += 1) {
          if (matches(entries[i])) return { value: entries[i], take: () => { this.seen.set(kind, i + 1); } };
        }
        return undefined;
      },
    });
  }
}

export async function play(scenario: Scenario, codex: CodexSide, log: OutputLog, cwd: string): Promise<void> {
  const stage = new Stage(codex, log, cwd);
  try {
    await scenario.run(stage);
    for (const id of stage.runner.active()) await stage.stop(id);
  } finally {
    stage.dispose();
    stage.driver.dispose();
    stage.runner.dispose();
  }
}
