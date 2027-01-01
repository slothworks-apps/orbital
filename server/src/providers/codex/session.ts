import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isCompactCommand } from '@orbital/shared/compaction';
import { DECLINED } from '@orbital/shared/toolActions';
import type { LaunchingCall } from '../../transcript/backgroundTasks.js';
import { AUTHENTICATION_FAILED } from '../../transcript/notices.js';
import type { LimitWindow } from '../../limits/logic.js';
import type { ChatMessage } from '../../types.js';
import type { DriverModes } from '../modes.js';
import type {
  DecisionResult, DriverEvent, DriverHost, DriverSession, DriverStart, HistoryPage, ResponseUsage, SessionCommand, TakenContextReport,
  UserTurn,
} from '../types.js';
import { Agents, type Agent } from './agents.js';
import { NO_FORM, answerTo, questionOf, type Approval } from './approvals.js';
import { Compactions } from './compaction.js';
import { historyPage, type PageRequest } from './history.js';
import { limitWindows, usageOf, usedUp, windowsOf } from './limits.js';
import { Hooks } from './hooks.js';
import { LOGIN_LOST, PLAN_CALL, callRow, callsOf, failedAs, failureRow, failureText, noticeRow, resultRow } from './items.js';
import { Loop } from './loop.js';
import { McpServers } from './mcp.js';
import { fenceConfig, fenceOfProcess, fencedSettings, holdsFence, isPlanMode, modeName, threadSettings, type Fence } from './modes.js';
import { Parking } from './parking.js';
import { IMPLEMENT_PLAN, planResultRow, type PlanFate } from './plan.js';
import { CodexUnavailableError, connect, greet, letGo, whileStarting, type Connection, type StartAppServer } from './process.js';
import {
  PLAN_COLLABORATION, ask, listPage, notification, openThread, skillsIn, terminal, turn as readTurn, turnsPage, record,
  type Ask, type AskedQuestion, type Notification, type Skill, type ThreadItem, type Turn, type UserInput,
} from './protocol.js';
import {
  ASK_USER_TOOL, CODEX_QUESTION_TOOL, answerToQuestions, answersEnvelope, askUserTool, askable, type CardQuestion,
} from './questions.js';
import { DisconnectedError, RpcError } from './rpc.js';
import type { OutputFiles } from './outputs.js';
import { Terminals } from './terminals.js';
import { namedForCodex, serveTools, toolServerConfig, type SessionToolServer } from './tools.js';

/** The longest an interrupt waits for the turn to be over: the user pressed Stop, and the session is theirs either way. */
const INTERRUPT_END_MS = 10_000;

/** How long the end of a turn waits to hear which of its commands still run. */
const TERMINALS_MS = 2_000;

/** The same for which of the plan's windows is used up. */
const LIMITS_MS = 5_000;

/** How long something that is on its way is waited for: whose thread it is, a call's row, a turn's start. */
const SOON_MS = 2_000;

/** A thread that never ran a turn was never written down, so there is nothing to go on from. */
const NEVER_WRITTEN = /no rollout found/i;

/** Codex lets one program at a time write to a conversation. The one it runs terminals in lets go a while after the last is closed. */
const OPEN_ELSEWHERE = /already has an active writer/i;
const OPEN_ELSEWHERE_SAID = 'This conversation is open in Codex somewhere else. Close it there first; ' +
  'Codex can take a minute to let go of it. A copy of it can be started right away.';

/** How long a process of Orbital's own that is still ending may keep the conversation from this one. */
const HANDOVER_MS = 10_000;

/** Codex did not take the conversation back to where the session was to go on from. */
class RewindRefused extends Error {}

/** Codex's word for a turn that the plan's usage limit ended, after whose reset it can go on. No other limit has one. */
const LIMIT_REACHED = 'usageLimitExceeded';

/** What a turn that ended so says to the Runner. */
const RATE_LIMIT = 'rate_limit';

/** Everything that is about one thread. */
type OfThread = Extract<Notification, { threadId: string }>;

/** Something the driver sends the agent as the user's words. */
interface Outgoing extends UserTurn {
  uuid: string;
  /** The Runner does not know of it: the words the user refused an ask with. */
  own: boolean;
}

/** A turn's plan, whole. */
type Plan = Extract<ThreadItem, { type: 'plan' }>;

type Asking<T extends Ask> = {
  ask: T;
  /** Answers Codex. `answered` resolves once it has been. */
  settle: (answer: unknown) => void;
  answered: Promise<unknown>;
  withdrawn: AbortController;
};

export interface CodexSessionDeps {
  /** Finds the process to run; throws the reason there is none. */
  appServer(): StartAppServer;
  modes(): DriverModes;
  outputs: OutputFiles | null;
  /** Resolves once no other process of Orbital's has the conversation; absent, none has. */
  free?: Promise<unknown>;
  /** What the answers of a thread took, its subagents' included. */
  taken(threadId: string): Promise<ResponseUsage[] | null>;
}

/** One `codex app-server` with one thread in it, told to the Runner as events. */
export class CodexSession implements DriverSession {
  readonly exited: Promise<void>;
  readonly mcp = new McpServers(() => this.ready());
  /** Codex's id of the conversation, once there is one. */
  threadId: string | null = null;
  private connection: Connection | null = null;
  /** The Runner let the session go, or was told it is over: nothing is told to it any more. */
  private closed = false;
  /** Its process was told to end, and may not have yet. */
  ending = false;
  /** The process is gone. */
  private gone = false;
  /** What went wrong, said by Orbital rather than read off the exit. */
  private failure: Error | null = null;

  private model: string | null;
  private effort: string | null;
  /** The effort the conversation came with, for what has to name one. */
  private threadEffort: string | null = null;
  /** The model or the effort was changed, and Codex has not heard yet. */
  private settingsChanged: boolean;
  /** The mode the session is in from the next turn on, and the one Codex was last told. */
  private mode: string;
  private threadMode: string;
  /** Codex's thread is in its plan mode, which it keeps apart from its sandbox. */
  private planning = false;
  private window: number | null = null;
  /** The last reading of the context, and whether it was told. */
  private used: number | null = null;
  private usedTold = true;
  /** The plan's windows as Codex last told of them, by kind. */
  private readonly windows = new Map<string, LimitWindow>();

  private queue: Outgoing[] = [];
  private sending = false;
  /** The turn in flight. */
  private turnId: string | null = null;
  /** The mode the turn in flight runs in; null while there is none. */
  private turnMode: string | null = null;
  /** The model the turn in flight runs on, and the one of every turn of this process. */
  private turnModel: string | null = null;
  private readonly turnModels = new Map<string, string>();
  /** The last turn whose end was read: its start can be heard of after it. */
  private endedTurn: string | null = null;
  private readonly ownMessages = new Set<string>();
  /** Given to the turn in flight, which has not taken them into the conversation yet, by their id. */
  private readonly steered = new Map<string, Outgoing>();
  private readonly listeners = new Set<() => void>();

  /** What it may write to, where that is some paths only. */
  private readonly fence: Fence | null;
  private readonly main: Loop;
  private readonly agents: Agents;
  private readonly terminals: Terminals;
  private readonly hooks: Hooks;
  private readonly compactions: Compactions;
  /** The plans of the turn in flight, and what became of every plan of this process. */
  private turnPlans: Plan[] = [];
  private readonly plans = new Map<string, PlanFate>();
  /** The questions Codex asked and their answers, of which it keeps nothing. */
  private readonly asked: { turnId: string; rows: ChatMessage[] }[] = [];
  /** What Codex said of itself, each once. */
  private readonly noticed = new Set<string>();

  private readonly parking = new Parking((error) => this.fail(error));
  /** The items an ask already named: a second one about the same needs an id of its own. */
  private readonly askedItems = new Set<string>();
  private toolServer: SessionToolServer | null = null;

  /** When this process began, and what it was already told of that answers took. */
  private readonly began = now();
  private readonly toldTaken = new Set<string>();

  constructor(private readonly start: DriverStart, private readonly host: DriverHost, private readonly deps: CodexSessionDeps) {
    const { writesOnly } = start.tools.extra ?? {};
    this.fence = writesOnly ? fenceOfProcess(writesOnly) : null;
    this.model = start.model ?? null;
    this.effort = start.effort ?? null;
    // The model goes with the thread; the effort only with a turn.
    this.settingsChanged = this.effort !== null;
    this.mode = start.permissionMode;
    this.threadMode = this.mode;
    const emit = (event: Exclude<DriverEvent, { type: 'turnEnded' }>) => this.emit(event);
    const loop = { emit, images: host.images, now };
    this.main = new Loop(null, { ...loop, model: () => this.turnModel });
    this.agents = new Agents(start.sessionId, {
      ...loop, emitTask: (event) => this.emit({ type: 'task', event }), registered: () => this.moved(),
    });
    this.terminals = new Terminals(start.sessionId, (event) => this.emit({ type: 'task', event }), deps.outputs);
    this.hooks = new Hooks(emit, () => this.newId(), now);
    this.compactions = new Compactions(emit);
    this.exited = this.live();
  }

  send(turn: UserTurn): void {
    this.queue.push({ ...turn, uuid: turn.uuid ?? randomUUID(), own: false });
    this.flush();
  }

  /**
   * Ends the turn, and resolves once Codex says it is over, so that a message
   * sent next cannot land in a turn that is still ending. A turn that is only
   * being asked for is waited for first: stopped before, the message would be
   * in no history at all.
   */
  async interrupt({ stopping = false }: { stopping?: boolean } = {}): Promise<void> {
    await this.until(() => this.turnId !== null || (!this.sending && this.queue.length === 0));
    const { turnId } = this;
    if (turnId === null || !this.connection || this.gone) return;
    // One whose end was read already is only being wound up.
    if (turnId !== this.endedTurn) await this.interruptTurn(this.threadId!, turnId);
    if (!stopping) await this.until(() => this.turnId !== turnId, INTERRUPT_END_MS);
  }

  close(): void {
    if (this.closed) return;
    this.ending = true;
    this.cutStreams();
    this.closed = true;
    this.parking.drop();
    this.hooks.clear();
    if (this.connection) letGo(this.connection.server);
  }

  kill(): void {
    this.ending = true;
    this.connection?.server.kill();
  }

  setModel(model: string, effort?: string): Promise<void> {
    this.model = model;
    if (effort !== undefined) this.effort = effort;
    this.settingsChanged = true;
    return Promise.resolve();
  }

  /**
   * From the next turn on: Codex runs a turn in the sandbox it began in,
   * whatever is changed meanwhile.
   */
  setMode(mode: string): Promise<void> {
    if (mode === this.mode) return Promise.resolve();
    this.mode = mode;
    if (this.turnMode !== null) {
      const { neverAsks } = this.deps.modes();
      const text = mode === this.turnMode
        ? `This turn runs in ${modeName(mode)}, and so will the next.`
        : `${modeName(mode)} holds from the next turn. This one keeps ${modeName(this.turnMode)}` +
          `${mode === neverAsks ? ', and what it asks for is allowed.' : '.'}`;
      this.emit({ type: 'notice', row: noticeRow(this.newId(), text, now(), 'notice') });
    }
    return Promise.resolve();
  }

  async stopTask(taskId: string): Promise<boolean> {
    const agent = this.agents.get(taskId);
    if (agent) {
      await this.until(() => agent.turnId !== null || !agent.working, SOON_MS);
      return agent.turnId !== null && this.interruptTurn(agent.threadId, agent.turnId);
    }
    const command = this.terminals.toStop(taskId);
    if (!command) return false;
    const answer = await this.quietly('thread/backgroundTerminals/terminate', command);
    if (record(answer)?.terminated === true) return true;
    this.terminals.notStopped(taskId);
    return false;
  }

  /** Codex's skills, which `/` asks for as `$` does in its own client (`inputFor`). */
  async commands(): Promise<SessionCommand[] | null> {
    return (await this.skills())?.map(({ name, description, source }) => ({ name, description, source })) ?? null;
  }

  /** Codex says how much there is, and of what it is made to nobody. */
  contextReport(): Promise<TakenContextReport> {
    const { used, window, model } = this;
    if (used === null || window === null || window <= 0) return Promise.resolve({ error: 'not_running' });
    const free = Math.max(0, window - used);
    return Promise.resolve({
      report: {
        model, totalTokens: used, rawMaxTokens: window, percentage: Math.round((used / window) * 100),
        categories: [
          { name: 'Conversation and instructions', tokens: used, kind: 'used' }, { name: 'Free space', tokens: free, kind: 'free' },
        ],
        mcpTools: [], memoryFiles: [], agents: [], skills: [],
      },
    });
  }

  launchingCall(toolUseId: string): LaunchingCall | undefined {
    return this.terminals.launchingCall(toolUseId);
  }

  /** The session's own conversation. Any other process would call its running turn interrupted. */
  history(request: PageRequest, models: ReadonlyMap<string, string>): Promise<HistoryPage> {
    const { connection, threadId } = this;
    if (!connection || threadId === null || this.gone) return Promise.reject(new DisconnectedError('Codex is not running'));
    return historyPage(connection.rpc, threadId, request, models, this.host.images, {
      rows: [...this.asked, ...this.main.openRows()], plans: this.plans, models: this.turnModels,
    });
  }

  /** The process and its thread, once both are there. Rejects when they will not be. */
  private async ready() {
    await this.until(() => this.threadId !== null);
    if (!this.connection || this.threadId === null || this.gone) throw new DisconnectedError('Codex is not running');
    return { rpc: this.connection.rpc, threadId: this.threadId };
  }

  private async skills(): Promise<Skill[] | null> {
    await this.until(() => this.threadId !== null);
    const answer = await this.quietly('skills/list', { cwds: [this.start.cwd] });
    return answer === null ? null : skillsIn(answer);
  }

  /** Whether this process still answers for `threadId`. */
  holds(threadId: string): boolean {
    return this.threadId === threadId && !this.gone && !this.closed;
  }

  /** Whether the process has `threadId` for itself: from before it was given it until it is gone. A copy leaves the original alone. */
  occupies(threadId: string): boolean {
    return !this.gone && threadId === (this.threadId ?? (this.start.fork ? undefined : this.start.providerSessionId));
  }

  private emit(event: Exclude<DriverEvent, { type: 'turnEnded' }>): void {
    if (!this.closed) this.run((async () => this.host.emit(event))());
  }

  /** Work nobody waits for. What goes wrong in it is this session's alone. */
  private run(work: Promise<unknown>): void {
    work.catch((error: unknown) => this.fail(error));
  }

  /** Orbital could not go on with the session: it ends as one whose process died, and says why. */
  private fail(error: unknown): void {
    if (this.gone) {
      console.warn('orbital: the end of a Codex session could not be dealt with:', error);
      return;
    }
    this.failure ??= error instanceof Error ? error : new Error(String(error));
    this.connection?.server.kill();
  }

  /** Asks Codex for something the session can do without: null where it refuses, or has no such method. */
  private async quietly(method: string, params: object): Promise<unknown> {
    try {
      return await this.connection?.rpc.call(method, params) ?? null;
    } catch (error) {
      if (!(error instanceof RpcError) && !(error instanceof DisconnectedError)) throw error;
      return null;
    }
  }

  /** False when it had ended by itself meanwhile, or with its process. */
  private async interruptTurn(threadId: string, turnId: string): Promise<boolean> {
    return await this.quietly('turn/interrupt', { threadId, turnId }) !== null;
  }

  private cutStreams(): void {
    this.main.cutStreams();
    for (const agent of this.agents.all()) agent.loop.cutStreams();
  }

  private moved(): void {
    for (const listener of [...this.listeners]) listener();
  }

  /** Resolves once `there` holds, the process is gone, or `ms` have passed. */
  private until(there: () => boolean, ms?: number): Promise<void> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      const look = (late = false) => {
        if (!late && !this.gone && !there()) return;
        clearTimeout(timer);
        this.listeners.delete(look);
        resolve();
      };
      if (this.gone || there()) {
        resolve();
        return;
      }
      this.listeners.add(look);
      if (ms !== undefined) timer = setTimeout(() => look(true), ms);
    });
  }

  /** The session from its process's start to its end. */
  private async live(): Promise<void> {
    // The driver has returned this session before anything is told of it.
    await Promise.resolve();
    let why = 'Codex could not be started';
    try {
      if (this.closed) return;
      this.connection = connect(this.deps.appServer(), {
        notification: (method, params) => this.onNotification(method, params),
        request: (method, params, id) => this.onRequest(method, params, id),
        failed: (error) => this.fail(error),
      });
      const { server } = this.connection;
      this.open().catch((error: unknown) => {
        // The exit says more than the call it cut off.
        if (!(error instanceof DisconnectedError)) this.failure = error instanceof Error ? error : new Error(String(error));
        server.end();
        // One that hangs while it starts does not read its input either.
        if (error instanceof CodexUnavailableError) server.kill();
      });
      ({ why } = await server.exited);
    } catch (error) {
      this.failure = error instanceof Error ? error : new Error(String(error));
    } finally {
      this.gone = true;
      this.toolServer?.revoke();
      this.terminals.close();
      this.moved();
      this.onGone(why);
    }
  }

  private onGone(why: string): void {
    this.hooks.clear();
    if (this.closed) return;
    this.cutStreams();
    this.parking.drop();
    const error = this.failure ?? new Error(why);
    if (error instanceof RewindRefused) {
      // Not a session that failed: the refusal is told to whoever holds the rewind.
      this.emit({ type: 'rewindRefused', message: error.message });
      this.emit({ type: 'exited', failure: null });
    } else {
      this.emit({ type: 'notice', row: noticeRow(this.newId(), error.message, now()) });
      this.emit({ type: 'exited', failure: { error } });
    }
    // An ask that is only now let go must not make the session look alive again.
    this.closed = true;
  }

  private async open(): Promise<void> {
    const { rpc } = this.connection!;
    await greet(rpc);
    this.toolServer = serveTools(this.start, () => this.threadId, this.start.tools.extra?.asksNobody ? [] : [
      askUserTool((callId, input, signal) => this.askUser(callId, input, signal)),
    ]);
    if (this.deps.free) await this.inTime(this.deps.free, HANDOVER_MS);
    const thread = await whileStarting('the conversation', this.openThread());
    if (this.closed) return;
    this.threadId = thread.id;
    this.model = thread.model ?? this.model;
    this.turnModel = this.model;
    this.threadEffort = thread.effort;
    this.planning = thread.planning;
    if (thread.id !== this.start.providerSessionId) this.emit({ type: 'providerSession', id: thread.id });
    this.emit({ type: 'ready', model: this.model });
    this.moved();
    this.flush();
  }

  private async openThread() {
    const { cwd, model, appendix, fork, rewind } = this.start;
    const { fence } = this;
    this.threadMode = this.mode;
    const options = {
      cwd, ...this.settingsOf(this.mode),
      ...(model !== undefined ? { model } : {}),
      ...(appendix !== null ? { developerInstructions: namedForCodex(appendix) } : {}),
      ...(this.toolServer || fence ? { config: { ...(this.toolServer ? toolServerConfig(this.toolServer) : {}), ...(fence ? fenceConfig(fence) : {}) } } : {}),
    };
    // Codex leaves out the turn that is named and everything after it, in the copy as in the original.
    const answer = await this.goOnFrom(fork ? 'thread/fork' : 'thread/resume', {
      ...options, ...(fork && rewind ? { beforeTurnId: rewind.at } : {}),
    }) ?? await this.connection!.rpc.call('thread/start', options);
    const thread = openThread(answer);
    if (!thread) throw new Error('Codex answered with no conversation');
    // Started in any other sandbox it could write to the paths of others.
    if (fence && (thread.permissions !== options.permissions || !holdsFence(fence, thread))) throw new Error('This Codex did not keep to the paths the session may write to. Update Codex, and start it again.');
    if (rewind && !fork) await this.revert(thread.id, rewind);
    return thread;
  }

  /** What a mode is to Codex's thread, for a session that may write to some paths only as well. */
  private settingsOf(mode: string) {
    return this.fence ? fencedSettings(mode, this.fence) : threadSettings(mode);
  }

  /** The conversation the session starts with, taken on or copied; null when there is none. */
  private async goOnFrom(method: 'thread/resume' | 'thread/fork', options: object): Promise<unknown> {
    const { resume, providerSessionId, rewind } = this.start;
    if (resume === undefined || providerSessionId === undefined) return null;
    try {
      return await this.connection!.rpc.call(method, { ...options, threadId: providerSessionId, excludeTurns: true });
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      if (OPEN_ELSEWHERE.test(error.message)) throw rewind ? new RewindRefused(OPEN_ELSEWHERE_SAID) : new Error(OPEN_ELSEWHERE_SAID);
      // With a place to go back to there was a conversation, so none is started in its stead.
      if (rewind) throw new RewindRefused(error.message);
      if (NEVER_WRITTEN.test(error.message)) return null;
      throw error;
    }
  }

  /**
   * Takes the conversation back to before a turn, for good. `dropsTurn` says
   * that the turn is meant to be the last one: a conversation that went on
   * since, in a terminal say, is left as it is.
   */
  private async revert(threadId: string, { at, dropsTurn }: NonNullable<DriverStart['rewind']>): Promise<void> {
    const { rpc } = this.connection!;
    try {
      if (dropsTurn !== undefined) {
        const last = turnsPage(await rpc.call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc' }));
        if (last?.turns[0]?.id !== at) throw new RewindRefused('The conversation has gone on since.');
      }
      await rpc.call('thread/revert', { threadId, beforeTurnId: at });
    } catch (error) {
      throw error instanceof RpcError ? new RewindRefused(error.message) : error;
    }
  }

  /**
   * Hands over what waits, one message at a time: into the running turn, or
   * as a new one. A message that comes too late for the turn it was meant for
   * waits for that turn's end and starts the next.
   */
  private flush(): void {
    this.run(this.handOver());
  }

  private async handOver(): Promise<void> {
    if (this.sending || this.threadId === null) return;
    this.sending = true;
    try {
      while (this.queue.length > 0 && !this.gone && !this.closed) {
        const message = this.queue[0];
        const { turnId } = this;
        const compact = !message.own && isCompactCommand(message.text);
        if (turnId === null) {
          await (compact ? this.compact(message) : this.startTurn(message));
        } else if (!compact && turnId !== this.endedTurn && await this.steer(message, turnId)) {
          this.taken(message);
        } else {
          await this.until(() => this.turnId !== turnId);
        }
      }
    } finally {
      this.sending = false;
      this.moved();
    }
  }

  /** By itself, not as the first: something more urgent can have come before it meanwhile. */
  private taken(message: Outgoing): void {
    this.queue = this.queue.filter((waiting) => waiting !== message);
  }

  private async steer(message: Outgoing, turnId: string): Promise<boolean> {
    this.noteOwn(message);
    const input = await this.inputFor(message);
    this.steered.set(message.uuid, message);
    try {
      await this.connection!.rpc.call('turn/steer', {
        threadId: this.threadId, expectedTurnId: turnId, clientUserMessageId: message.uuid, input,
      });
    } catch {
      // The turn has just ended, or is one that takes no message.
      this.steered.delete(message.uuid);
      return false;
    }
    // Codex took it, and ended the turn without it.
    return turnId !== this.endedTurn || !this.steered.delete(message.uuid);
  }

  /** Codex says yes to a message before it is in the conversation. One the turn ended without is in none, so it starts the next. */
  private takeBack(): void {
    const left = [...this.steered.values()].filter((message) => !this.queue.includes(message));
    for (const { uuid } of left) this.steered.delete(uuid);
    this.queue.unshift(...left);
    if (left.length > 0) this.flush();
  }

  private async startTurn(message: Outgoing): Promise<void> {
    this.noteOwn(message);
    const { mode, settingsChanged: changed } = this;
    const planning = isPlanMode(mode);
    const settings = {
      ...(changed && this.model !== null ? { model: this.model } : {}),
      ...(changed && this.effort !== null ? { effort: this.effort } : {}),
      ...(mode !== this.threadMode ? this.settingsOf(mode) : {}),
      ...(planning !== this.planning ? { collaborationMode: this.collaborationMode(planning) } : {}),
    };
    this.settingsChanged = false;
    this.turnMode = mode;
    this.turnModel = this.model;
    // Running from here: the session's status must not wait for the answer.
    this.emit({ type: 'turnRunning' });
    const input = await this.inputFor(message);
    let answer: unknown;
    try {
      answer = await this.connection!.rpc.call('turn/start', {
        threadId: this.threadId, clientUserMessageId: message.uuid, input, ...settings,
      });
    } catch (error) {
      if (!(error instanceof RpcError)) return;
      this.settingsChanged ||= changed;
      await this.notStarted(message, error);
      return;
    }
    this.taken(message);
    this.threadMode = mode;
    this.planning = planning;
    if (changed) this.emit({ type: 'ready', model: this.model });
    const started = readTurn(record(answer)?.turn);
    if (started) this.turnStarted(started.id);
  }

  /** The message as Codex takes it. One that begins with `/name` of a skill brings the skill, and keeps its words. */
  private async inputFor(message: Outgoing): Promise<UserInput[]> {
    const input = inputOf(message);
    const name = message.own ? undefined : /^\/([^\s/]+)(?=\s|$)/.exec(message.text)?.[1];
    const asked = name !== undefined ? (await this.skills())?.find((skill) => skill.name === name) : undefined;
    return asked ? [...input, { type: 'skill', name: asked.name, path: asked.path }] : input;
  }

  /** Codex takes its way of working whole, with the model and the effort in it. */
  private collaborationMode(planning: boolean) {
    return {
      mode: planning ? PLAN_COLLABORATION : 'default',
      settings: { model: this.model, reasoning_effort: this.effort ?? this.threadEffort, developer_instructions: null },
    };
  }

  /** The user's `/compact`: a turn of Codex's own, with no message in it. */
  private async compact(message: Outgoing): Promise<void> {
    const { endedTurn } = this;
    this.emit({ type: 'turnRunning' });
    if (/\s/.test(message.text.trim())) {
      const text = 'Codex takes no words with /compact, so yours were left out.';
      this.emit({ type: 'notice', row: noticeRow(this.newId(), text, now(), 'notice') });
    }
    this.compactions.ask();
    try {
      await this.connection!.rpc.call('thread/compact/start', { threadId: this.threadId });
    } catch (error) {
      if (!(error instanceof RpcError)) return;
      this.compactions.turnEnded(null);
      await this.notStarted(message, error);
      return;
    }
    this.taken(message);
    const began = () => this.turnId !== null || this.endedTurn !== endedTurn;
    await this.until(began, SOON_MS);
    if (!began()) await this.endTurn(null);
  }

  private async notStarted(message: Outgoing, error: RpcError): Promise<void> {
    this.taken(message);
    const text = failureText({ error: { message: error.message, details: null, code: null } });
    this.emit({ type: 'notice', row: noticeRow(this.newId(), text, now()) });
    await this.endTurn(text);
  }

  private noteOwn({ own, uuid }: Outgoing): void {
    if (own) this.ownMessages.add(uuid);
  }

  /** Heard twice, from the answer to `turn/start` and as a notification, in either order. */
  private turnStarted(id: string): void {
    if (this.turnId === id || this.endedTurn === id) return;
    this.turnId = id;
    this.runsOn(this.turnModel);
    this.emit({ type: 'turnRunning' });
    this.moved();
  }

  private runsOn(model: string | null): void {
    this.turnModel = model;
    if (this.turnId !== null && model !== null) this.turnModels.set(this.turnId, model);
  }

  private onNotification(method: string, params: unknown): void {
    if (this.closed) return;
    const about = notification(method, params);
    if (!about) return;
    if (about.method === 'notice') {
      if (about.threadId === null || about.threadId === this.threadId) this.notice(about.level, about.text);
      if (about.model && about.threadId === this.threadId) this.runsOn(about.model);
    } else if (about.method === 'account/rateLimits/updated') {
      this.limitsHeard(about.snapshot);
    } else if (about.method === 'mcpServer/startupStatus/updated') {
      if (about.threadId === null || about.threadId === this.threadId) this.mcp.heard(about);
    } else if (about.method === 'serverRequest/resolved') {
      this.parking.withdraw(about.requestId);
    } else if (this.threadId !== null) {
      if (about.threadId === this.threadId) this.ofMain(about);
      else this.ofAgent(about);
    }
  }

  private notice(level: 'notice' | 'warning', text: string): void {
    if (this.noticed.has(text)) return;
    this.noticed.add(text);
    this.emit({ type: 'notice', row: noticeRow(this.newId(), text, now(), level) });
  }

  private limitsHeard(snapshot: unknown): void {
    for (const window of windowsOf(snapshot)) {
      if (isDeepStrictEqual(this.windows.get(window.kind), window)) continue;
      this.windows.set(window.kind, window);
      this.emit({ type: 'limit', rejected: null, usage: usageOf(window) });
    }
  }

  /** The turn stopped on a used up window. Codex says which with its last answer; where it did not, it is asked. */
  private async limitReached(): Promise<void> {
    const known = () => usedUp([...this.windows.values()], Date.now());
    if (known() === null) {
      const answer = await this.inTime(this.quietly('account/rateLimits/read', {}), LIMITS_MS);
      for (const window of limitWindows(answer)) this.windows.set(window.kind, window);
    }
    this.emit({ type: 'limit', rejected: known() ?? { resetsAt: null, rateLimitType: null }, usage: null });
  }

  private ofMain(about: OfThread): void {
    switch (about.method) {
      case 'turn/started':
        this.turnStarted(about.turn.id);
        return;
      case 'turn/completed':
        this.run(this.turnCompleted(about.turn));
        return;
      case 'thread/tokenUsage/updated':
        this.used = about.used;
        this.usedTold = false;
        this.window = about.window ?? this.window;
        // Between turns it is what a resumed conversation already holds.
        if (this.turnId === null) this.tellUsage();
        return;
      case 'hook/started':
        this.hooks.started(about.run);
        return;
      case 'hook/completed':
        this.hooks.completed(about.run);
        return;
      case 'item/started':
        if (about.item.type === 'contextCompaction') {
          this.compactions.started(this.used);
          return;
        }
        break;
      case 'item/completed': {
        const { item } = about;
        if (item.type === 'contextCompaction') {
          this.compactions.completed(item.id, this.used, now());
          // It said how much is left.
          this.usedTold = true;
          return;
        }
        if (item.type === 'plan') {
          this.turnPlans.push(item);
          this.plans.set(item.id, 'open');
        }
        const steered = item.type === 'userMessage' && item.clientId !== null ? this.steered.get(item.clientId) : undefined;
        if (steered) {
          this.steered.delete(steered.uuid);
          if (!steered.own) this.emit({ type: 'messageTaken', uuid: steered.uuid });
        }
        if (item.type === 'hookPrompt' && !this.hooks.isNew(item.texts.join('\n'))) return;
        // The user's own messages are the Runner's to show, but one it does not know of.
        if (item.type === 'userMessage' && (item.clientId === null || !this.ownMessages.delete(item.clientId))) {
          this.main.cutStreams();
          return;
        }
      }
    }
    this.ofLoop(this.main, about);
  }

  /** What comes from another thread, which is a subagent's, or will be said to be. */
  private ofAgent(about: OfThread): void {
    const agent = this.agents.get(about.threadId);
    if (!agent) this.agents.hold(about.threadId, () => this.ofAgent(about));
    else if (about.method === 'turn/started') this.agents.turnStarted(agent, about.turn.id);
    else if (about.method === 'turn/completed') this.run(this.agentTurnCompleted(agent, about.turn));
    else this.ofLoop(agent.loop, about);
    this.moved();
  }

  private ofLoop(loop: Loop, about: OfThread): void {
    switch (about.method) {
      case 'item/started':
        if (about.item.type === 'commandExecution') this.terminals.began(about.item.id);
        loop.started(about.item, about.turnId);
        this.agents.heardOf(about.threadId, about.item);
        this.moved();
        return;
      case 'item/completed':
        loop.completed(about.item);
        this.agents.heardOf(about.threadId, about.item);
        if (about.item.type === 'commandExecution') this.terminals.ended(about.item);
        return;
      case 'item/agentMessage/delta':
        loop.write(about.itemId, 'assistant', about.method, 0, about.delta);
        return;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        loop.write(about.itemId, 'thinking', about.method, about.part, about.delta);
        return;
      case 'item/commandExecution/outputDelta':
        this.terminals.wrote(about.itemId, about.delta);
    }
  }

  private tellUsage(): void {
    if (this.used !== null && !this.usedTold) this.emit({ type: 'contextUsed', tokens: this.used });
    this.usedTold = true;
  }

  /** Tells what the answers since the last time took. Codex has written it down by the time it ends a turn. */
  private async tellTaken(): Promise<void> {
    const all = await this.deps.taken(this.threadId!) ?? [];
    const fresh = all.filter(({ id, at }) => !this.toldTaken.has(id) && (at === null || at >= this.began));
    if (fresh.length === 0) return;
    for (const { id } of fresh) this.toldTaken.add(id);
    this.emit({ type: 'usage', responses: fresh });
  }

  private async turnCompleted(turn: Turn): Promise<void> {
    this.endedTurn = turn.id;
    this.takeBack();
    this.run(this.tellTaken());
    this.main.cutStreams();
    this.parking.drop(this.threadId);
    this.hooks.clear();
    const plans = this.turnPlans;
    this.turnPlans = [];
    await this.leaveRunning(this.main, turn, this.threadId!);
    const failed = failureRow(turn, now());
    const code = failed ? turn.error?.code : undefined;
    const loginLost = code === LOGIN_LOST;
    if (code === LIMIT_REACHED) await this.limitReached();
    // The Runner has a row of its own for a compaction that failed, and for a login that is gone.
    const itsOwn = this.compactions.turnEnded(failed?.text ?? null);
    if (failed && loginLost) this.emit({ type: 'loginLost', kind: 'claude', text: failed.text ?? '', timestamp: failed.timestamp });
    else if (failed && !itsOwn) this.emit({ type: 'notice', row: failed });
    // Not with a message waiting: it was written before the plan was read, and goes on without it.
    const plan = turn.status === 'completed' && this.queue.length === 0 ? plans.pop() : undefined;
    for (const { id } of plans) this.planIs(id, 'refused');
    this.turnMode = null;
    const next = plan ? await this.askAboutPlan(plan) : null;
    if (next === null) {
      await this.endTurn(code === LIMIT_REACHED ? RATE_LIMIT : loginLost ? AUTHENTICATION_FAILED : failed?.text ?? null, loginLost);
      return;
    }
    // The answer starts the next turn, and to the Runner the two are one.
    this.queue.unshift(next);
    this.tellUsage();
    this.turnId = null;
    this.moved();
    this.flush();
  }

  private async agentTurnCompleted(agent: Agent, turn: Turn): Promise<void> {
    this.run(this.tellTaken());
    agent.loop.cutStreams();
    this.parking.drop(agent.threadId);
    // First: what it leaves running keeps the session from being put to sleep.
    await this.leaveRunning(agent.loop, turn, agent.threadId);
    this.agents.turnEnded(agent, turn);
    this.moved();
  }

  /** The turn is over. Its commands that are not become tasks; whatever else a cut turn left open has no end. */
  private async leaveRunning(loop: Loop, turn: Turn, threadId: string): Promise<void> {
    const open = loop.openCommands().filter(({ id }) => !this.terminals.has(id));
    if (open.length > 0) {
      const answer = await this.inTime(this.quietly('thread/backgroundTerminals/list', { threadId }), TERMINALS_MS);
      const running = new Map((listPage(answer, terminal)?.data ?? []).map((it) => [it.itemId, it.processId]));
      for (const command of open) {
        const processId = running.get(command.id);
        // It can have ended while Codex was asked.
        if (processId === undefined || !loop.item(command.id)) continue;
        this.terminals.outlives(threadId, command, processId);
        loop.release(command.id);
      }
    }
    if (turn.status !== 'completed') loop.dropOpen((id) => this.terminals.has(id));
  }

  private async inTime<T>(answer: Promise<T>, ms: number): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private planIs(id: string, fate: Exclude<PlanFate, 'open'>): void {
    this.plans.set(id, fate);
    this.main.message([planResultRow(id, fate, now())]);
  }

  /** The user's answer to a plan, as the message that carries it on; null when there is nothing to go on with. */
  private askAboutPlan({ id, text }: Plan): Promise<Outgoing | null> {
    return new Promise((resolve) => {
      const withdrawn = new AbortController();
      this.parking.add({
        threadId: this.threadId, withdrawn,
        put: async () => {
          const result = await this.host.decide({
            id, kind: 'plan', toolName: PLAN_CALL, input: { plan: text }, action: { kind: 'plan' }, agent: null, signal: withdrawn.signal,
          });
          this.planIs(id, result.allowed ? 'approved' : 'refused');
          resolve(result.allowed ? ownMessage(IMPLEMENT_PLAN) : result.reason !== undefined ? ownMessage(result.reason) : null);
        },
        drop: () => {
          this.planIs(id, 'refused');
          resolve(null);
        },
      });
    });
  }

  private async endTurn(error: string | null, loginLost = false): Promise<void> {
    const modelUsage = this.model !== null && this.window !== null ? { [this.model]: { contextWindow: this.window } } : {};
    this.emit({ type: 'turnResult', usage: {}, modelUsage });
    this.tellUsage();
    // What waits starts the next turn at once: the session does not ask for
    // what it already has.
    const more = this.queue.length > 0;
    if (more) this.emit({ type: 'busy', busy: true });
    if (!this.closed) await this.host.emit({ type: 'turnEnded', error, loginLost });
    this.turnId = null;
    this.turnMode = null;
    this.moved();
    // Not awaited: the next turn is started by whoever waits for this one's end.
    if (more) {
      void this.until(() => this.turnId !== null || (!this.sending && this.queue.length === 0))
        .then(() => this.emit({ type: 'busy', busy: false }));
    }
  }

  private onRequest(method: string, params: unknown, requestId: string | number): Promise<unknown> | null {
    const about = ask(method, params);
    if (!about) return method === 'mcpServer/elicitation/request' ? Promise.resolve(NO_FORM) : null;
    if (this.closed) return Promise.resolve(answerTo(about, { allowed: false, message: '' }));
    if (about.kind === 'mcpTool' && this.isOwnTool(about)) return Promise.resolve(answerTo(about, { allowed: true }));
    let settle: (answer: unknown) => void = () => {};
    const answered = new Promise<unknown>((resolve) => { settle = resolve; });
    const withdrawn = new AbortController();
    const asking = { settle, answered, withdrawn };
    this.parking.add({
      threadId: about.threadId, requestId, withdrawn,
      put: () => (about.kind === 'questions' ? this.putQuestions({ ...asking, ask: about }) : this.putApproval({ ...asking, ask: about })),
      drop: () => settle(answerTo(about, { allowed: false, message: '' })),
    });
    return answered;
  }

  private loopOf(threadId: string): Loop | undefined {
    return threadId === this.threadId ? this.main : this.agents.get(threadId)?.loop;
  }

  /**
   * Whether the ask is for a tool of Orbital's own that needs no card. Not by
   * the server's name alone, which anything in the user's configuration could
   * have: the session has to have been given its server, and the call to be
   * one Codex is making on it.
   */
  private isOwnTool(about: Extract<Ask, { kind: 'mcpTool' }>): boolean {
    if (!this.toolServer || about.server !== this.toolServer.name || about.environmentId !== null) return false;
    const item = this.itemOf(about);
    return item?.type === 'mcpToolCall' && item.pluginId === null && item.environmentId === null &&
      this.toolServer.needsNoCard(about.tool);
  }

  /** The item an ask is about. One for an MCP call names no item, so it is known by what it calls. */
  private itemOf(about: Approval): ThreadItem | undefined {
    const loop = this.loopOf(about.threadId);
    if (about.kind !== 'mcpTool') return loop?.item(about.itemId);
    return loop?.open().find((item) =>
      item.type === 'mcpToolCall' && item.server === about.server && item.tool === about.tool &&
      !this.askedItems.has(item.id) && isDeepStrictEqual(item.arguments, about.params));
  }

  /** Why the user is not asked for a change outside the paths the session may write to, or null. It is not theirs to allow from a card. */
  private outOfFence(about: Approval, item: ThreadItem | undefined): string | null {
    const { writesOnly, guardEdit } = this.start.tools.extra ?? {};
    if (!writesOnly) return null;
    if (about.kind === 'permissions' && record(about.permissions.fileSystem)) return 'Orbital does not widen where you may write. Keep to your paths.';
    if (about.kind !== 'fileChange' || !item || !guardEdit) return null;
    const files = callsOf(item).flatMap(({ toolInput: { path, from } }) => [path, from].filter((file) => typeof file === 'string'));
    return files.map((file) => guardEdit(file)).find((no) => no !== null) ?? null;
  }

  private async putApproval({ ask: about, settle, answered, withdrawn }: Asking<Approval>): Promise<void> {
    const ofAgent = about.threadId !== this.threadId;
    if (ofAgent) await this.until(() => this.loopOf(about.threadId) !== undefined || withdrawn.signal.aborted, SOON_MS);
    if (withdrawn.signal.aborted) return;
    // Only now can it be told whose call it is.
    if (about.kind === 'mcpTool' && this.isOwnTool(about)) {
      settle(answerTo(about, { allowed: true }));
      return;
    }
    // One of a thread nothing ever named has nowhere else to be shown.
    const loop = this.loopOf(about.threadId) ?? this.main;
    const item = this.itemOf(about);
    const fenced = this.outOfFence(about, item);
    if (fenced !== null) {
      settle(answerTo(about, { allowed: false, message: '', byUser: true }));
      this.queue.unshift(ownMessage(fenced));
      void answered.then(() => this.flush());
      return;
    }
    const question = questionOf(about, item, this.start.cwd);
    if (!question) {
      settle(answerTo(about, { allowed: false, message: '', byUser: true }));
      return;
    }
    const { call, ...shown } = question;
    // The card sits at the row of its call. An ask about none that is on
    // screen, or a second one about the same, brings its own.
    const itsRow = item !== undefined && loop.shows(item.id) && !this.askedItems.has(item.id);
    const id = itsRow ? item.id : `ask:${this.newId()}`;
    if (item) this.askedItems.add(item.id);
    if (!itsRow) loop.message([callRow({ ...call, id }, now())]);
    const result: DecisionResult = await this.host.decide({
      id, kind: 'permission', ...shown, signal: withdrawn.signal,
      agent: ofAgent ? { call: () => this.agents.mainCallOf(about.threadId, this.threadId) } : null,
    });
    if (!itsRow) {
      loop.message([resultRow(id, now(), result.allowed ? { text: 'Allowed.' } : failedAs(DECLINED))]);
    }
    if (withdrawn.signal.aborted) {
      this.goOn();
      return;
    }
    // An interrupt is of the main turn: a subagent whose ask it closes is told no, and works on.
    settle(answerTo(about, ofAgent && !result.allowed && !this.closed ? { ...result, byUser: true } : result));
    if (!result.allowed && !result.byUser && !ofAgent) this.parking.drop(this.threadId);
    if (!result.allowed && result.reason !== undefined) {
      // A subagent takes no message, so its words go to the main loop as well.
      this.queue.unshift(ownMessage(result.reason));
      // Codex reads the no first, then why.
      void answered.then(() => this.flush());
    }
  }

  /** Codex's own questions, which it asks in plan mode and keeps no item of. */
  private async putQuestions({ ask: about, settle, withdrawn }: Asking<Extract<Ask, { kind: 'questions' }>>): Promise<void> {
    const questions = askable(about.questions);
    if (questions.length < about.questions.length) {
      this.notice('warning', 'Codex asked for a password or a key. Orbital does not pass those on, so it was left unanswered.');
    }
    if (this.start.tools.extra?.asksNobody) {
      settle(answerToQuestions(about.questions, { allowed: false, message: 'The user does not answer this session. Put the question into your report instead.' }));
      return;
    }
    if (about.threadId !== this.threadId || questions.length === 0) {
      settle(answerToQuestions(about.questions, { allowed: false, message: '' }));
      return;
    }
    const { itemId: id } = about;
    const input = { questions: questions.map(cardQuestionOf) };
    const rows = [callRow({ id, toolName: CODEX_QUESTION_TOOL, toolInput: input, action: { kind: 'question' } }, now())];
    if (this.turnId !== null) this.asked.push({ turnId: this.turnId, rows });
    this.emit({ type: 'toolCalls', opened: [id], settled: [] });
    this.main.message([...rows]);
    const result = await this.decideQuestion(id, CODEX_QUESTION_TOOL, input, withdrawn);
    const answers = answersEnvelope(result);
    const answer = resultRow(id, now(), answers !== null ? { text: answers } : failedAs('Not answered.'));
    rows.push(answer);
    this.main.message([answer]);
    this.emit({ type: 'toolCalls', opened: [], settled: [id] });
    if (!withdrawn.signal.aborted) settle(answerToQuestions(about.questions, result.allowed ? result : { allowed: false, message: '' }));
  }

  /** The questions of `ask_user`, as the call's result; null when nobody answered. */
  private askUser(callId: string, input: { questions: CardQuestion[] }, signal?: AbortSignal): Promise<string | null> {
    return new Promise((resolve) => {
      const withdrawn = new AbortController();
      if (signal?.aborted) withdrawn.abort();
      signal?.addEventListener('abort', () => withdrawn.abort(), { once: true });
      this.parking.add({
        threadId: this.threadId, withdrawn,
        put: async () => {
          // The call comes over HTTP and its row over stdio, in either order.
          await this.until(() => this.main.item(callId) !== undefined || withdrawn.signal.aborted, SOON_MS);
          resolve(withdrawn.signal.aborted ? null : answersEnvelope(await this.decideQuestion(callId, ASK_USER_TOOL, input, withdrawn)));
        },
        drop: () => resolve(null),
      });
    });
  }

  private async decideQuestion(
    id: string, toolName: string, input: { questions: CardQuestion[] }, withdrawn: AbortController,
  ): Promise<DecisionResult> {
    const result = await this.host.decide({
      id, kind: 'question', toolName, input, action: { kind: 'question' }, agent: null, signal: withdrawn.signal,
    });
    if (withdrawn.signal.aborted) this.goOn();
    return result;
  }

  /** Codex went on without an answer, and so does the session: its status is what runs now. */
  private goOn(): void {
    if (this.turnId !== null && this.turnId !== this.endedTurn) this.emit({ type: 'turnRunning' });
    else if (this.turnId === null) this.emit({ type: 'busy', busy: false });
  }

  private newId(): string {
    return `${this.start.sessionId}:${this.host.nextSeq()}:0`;
  }
}

const now = () => new Date().toISOString();

const ownMessage = (text: string): Outgoing => ({ text, images: [], uuid: randomUUID(), own: true });

const cardQuestionOf = ({ question, header, options }: AskedQuestion): CardQuestion => ({ question, header, options, multiSelect: false });

function inputOf({ text, images }: UserTurn): UserInput[] {
  return [
    ...(text !== '' ? [{ type: 'text' as const, text, text_elements: [] as [] }] : []),
    ...images.map(({ mediaType, base64 }) => ({ type: 'image' as const, url: `data:${mediaType};base64,${base64}` })),
  ];
}
