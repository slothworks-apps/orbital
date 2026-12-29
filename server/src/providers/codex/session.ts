import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ChatMessage } from '../../types.js';
import type { ToolServerCall } from '../toolServer.js';
import type {
  DecisionResult, DriverEvent, DriverHost, DriverSession, DriverStart, HistoryPage, UserTurn,
} from '../types.js';
import { NO_FORM, answerTo, questionOf } from './approvals.js';
import { historyPage, type PageRequest } from './history.js';
import { REASONING_BREAK, callRow, failureRow, failureText, noticeRow, resultRow, rowsOf } from './items.js';
import { approvalPolicyFor } from './modes.js';
import { CodexUnavailableError, connect, greet, whileStarting, type Connection, type StartAppServer } from './process.js';
import { ask, notification, openThread, turn as readTurn, record, type Ask, type ThreadItem, type Turn, type UserInput } from './protocol.js';
import { DisconnectedError, RpcError } from './rpc.js';
import { serveTools, toolServerConfig, type SessionToolServer } from './tools.js';

/** The longest an interrupt waits for the turn to be over: the user pressed Stop, and the session is theirs either way. */
const INTERRUPT_END_MS = 10_000;

/** The longest a call that reached Orbital's tools waits to hear from Codex which one it is. */
const CALL_ID_MS = 2000;

/** A thread that never ran a turn was never written down, so there is nothing to go on from. */
const NEVER_WRITTEN = /no rollout found/i;

/** Something the driver sends the agent as the user's words. */
interface Outgoing extends UserTurn {
  uuid: string;
  /** The Runner does not know of it: the words the user refused an ask with. */
  own: boolean;
}

/** Text of one item as it is written. */
interface Stream {
  role: 'assistant' | 'thinking';
  text: string;
  /** Which of a reasoning's texts is shown, and its part being written. */
  source: string;
  part: number;
}

/** An approval on its way to the user, or in front of them. */
interface Parked {
  ask: Ask;
  requestId: string | number;
  answer: Promise<unknown>;
  settle: (answer: unknown) => void;
  /** Aborted when Codex takes the ask back. */
  withdrawn: AbortController;
}

/** One `codex app-server` with one thread in it, told to the Runner as events. */
export class CodexSession implements DriverSession {
  readonly exited: Promise<void>;
  /** Codex's id of the conversation, once there is one. */
  threadId: string | null = null;
  private connection: Connection | null = null;
  /** The Runner let the session go, or was told it is over: nothing is told to it any more. */
  private closed = false;
  /** The process is gone. */
  private gone = false;
  /** What went wrong, said by Orbital rather than read off the exit. */
  private failure: Error | null = null;

  private model: string | null;
  private effort: string | null;
  /** The model or the effort was changed, and Codex has not heard yet. */
  private settingsChanged: boolean;
  private window: number | null = null;
  private used: number | null = null;

  private queue: Outgoing[] = [];
  private sending = false;
  /** The turn in flight. */
  private turnId: string | null = null;
  /** The last turn whose end was read: its start can be heard of after it. */
  private endedTurn: string | null = null;
  private readonly ownMessages = new Set<string>();
  private readonly listeners = new Set<() => void>();

  private readonly streams = new Map<string, Stream>();
  /** Items that began and are not over. */
  private readonly items = new Map<string, ThreadItem>();
  /** The rows of calls that are out, by id. */
  private readonly shownCalls = new Set<string>();

  private readonly asks: Parked[] = [];
  private asking: Parked | null = null;
  /** The items an ask already named: a second one about the same needs an id of its own. */
  private readonly askedItems = new Set<string>();
  private toolServer: SessionToolServer | null = null;
  /** The calls of Orbital's tools that reached them, by their items. */
  private readonly servedCalls = new Set<string>();

  constructor(private readonly start: DriverStart, private readonly host: DriverHost, private readonly appServer: () => StartAppServer) {
    this.model = start.model ?? null;
    this.effort = start.effort ?? null;
    // The model goes with the thread; the effort only with a turn.
    this.settingsChanged = this.effort !== null;
    this.exited = this.live();
  }

  send(turn: UserTurn): void {
    this.queue.push({ ...turn, uuid: turn.uuid ?? randomUUID(), own: false });
    void this.flush();
  }

  /**
   * Ends the turn, and resolves once Codex says it is over, so that a message
   * sent next cannot land in a turn that is still ending. A turn that is only
   * being asked for is waited for first: stopped before, the message would be
   * in no history at all.
   */
  async interrupt({ stopping = false }: { stopping?: boolean } = {}): Promise<void> {
    await this.until(() => this.turnId !== null || (!this.sending && this.queue.length === 0));
    const { turnId, connection } = this;
    if (turnId === null || !connection || this.gone) return;
    try {
      await connection.rpc.call('turn/interrupt', { threadId: this.threadId, turnId });
    } catch (error) {
      // It ended by itself meanwhile, or with its process.
      if (!(error instanceof RpcError) && !(error instanceof DisconnectedError)) throw error;
    }
    if (!stopping) await this.until(() => this.turnId !== turnId, INTERRUPT_END_MS);
  }

  close(): void {
    if (this.closed) return;
    this.cutStreams();
    this.closed = true;
    this.dropAsks();
    this.connection?.server.end();
  }

  kill(): void {
    this.connection?.server.kill();
  }

  setModel(model: string, effort?: string): Promise<void> {
    this.model = model;
    if (effort !== undefined) this.effort = effort;
    this.settingsChanged = true;
    return Promise.resolve();
  }

  /** The session's own conversation. Any other process would call its running turn interrupted. */
  history(request: PageRequest): Promise<HistoryPage> {
    const { connection, threadId } = this;
    if (!connection || threadId === null || this.gone) return Promise.reject(new DisconnectedError('Codex is not running'));
    return historyPage(connection.rpc, threadId, request, this.host.images);
  }

  /** Whether this process still answers for `threadId`. */
  holds(threadId: string): boolean {
    return this.threadId === threadId && !this.gone && !this.closed;
  }

  private emit(event: Exclude<DriverEvent, { type: 'turnEnded' }>): void {
    if (!this.closed) void this.host.emit(event);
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
      this.connection = connect(this.appServer(), {
        notification: (method, params) => this.onNotification(method, params),
        request: (method, params, id) => this.onRequest(method, params, id),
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
      this.moved();
      this.onGone(why);
    }
  }

  private onGone(why: string): void {
    if (this.closed) return;
    this.cutStreams();
    this.dropAsks();
    const error = this.failure ?? new Error(why);
    this.emit({ type: 'notice', row: noticeRow(this.newId(), error.message, now()) });
    this.emit({ type: 'exited', failure: { error } });
    // An ask that is only now let go must not make the session look alive again.
    this.closed = true;
  }

  private async open(): Promise<void> {
    const { rpc } = this.connection!;
    await greet(rpc);
    this.toolServer = serveTools(this.start, (call) => this.callIdOf(call));
    const thread = await whileStarting('the conversation', this.openThread());
    if (this.closed) return;
    this.threadId = thread.id;
    this.model = thread.model ?? this.model;
    if (thread.id !== this.start.providerSessionId) this.emit({ type: 'providerSession', id: thread.id });
    this.emit({ type: 'ready', model: this.model });
    this.moved();
    void this.flush();
  }

  private async openThread() {
    const { rpc } = this.connection!;
    const { cwd, permissionMode, model, appendix, resume, providerSessionId } = this.start;
    const options = {
      cwd, permissions: permissionMode, approvalPolicy: approvalPolicyFor(permissionMode),
      ...(model !== undefined ? { model } : {}),
      ...(appendix !== null ? { developerInstructions: appendix } : {}),
      ...(this.toolServer ? { config: toolServerConfig(this.toolServer) } : {}),
    };
    let answer: unknown;
    if (resume !== undefined && providerSessionId !== undefined) {
      try {
        answer = await rpc.call('thread/resume', { ...options, threadId: providerSessionId, excludeTurns: true });
      } catch (error) {
        if (!(error instanceof RpcError) || !NEVER_WRITTEN.test(error.message)) throw error;
      }
    }
    answer ??= await rpc.call('thread/start', options);
    const thread = openThread(answer);
    if (!thread) throw new Error('Codex answered with no conversation');
    return thread;
  }

  /**
   * Hands over what waits, one message at a time: into the running turn, or
   * as a new one. A message that comes too late for the turn it was meant for
   * waits for that turn's end and starts the next.
   */
  private async flush(): Promise<void> {
    if (this.sending || this.threadId === null) return;
    this.sending = true;
    try {
      while (this.queue.length > 0 && !this.gone && !this.closed) {
        const message = this.queue[0];
        const { turnId } = this;
        if (turnId === null) {
          await this.startTurn(message);
        } else if (await this.steer(message, turnId)) {
          this.queue.shift();
          if (!message.own) this.emit({ type: 'messageTaken', uuid: message.uuid });
        } else {
          await this.until(() => this.turnId !== turnId);
        }
      }
    } finally {
      this.sending = false;
      this.moved();
    }
  }

  private async steer(message: Outgoing, turnId: string): Promise<boolean> {
    this.noteOwn(message);
    try {
      await this.connection!.rpc.call('turn/steer', {
        threadId: this.threadId, expectedTurnId: turnId, clientUserMessageId: message.uuid, input: inputOf(message),
      });
      return true;
    } catch {
      // The turn has just ended, or is one that takes no message.
      return false;
    }
  }

  private async startTurn(message: Outgoing): Promise<void> {
    this.noteOwn(message);
    // Running from here: the session's status must not wait for the answer.
    this.emit({ type: 'turnRunning' });
    const settings = this.settingsChanged
      ? { ...(this.model !== null ? { model: this.model } : {}), ...(this.effort !== null ? { effort: this.effort } : {}) }
      : {};
    const changed = this.settingsChanged;
    this.settingsChanged = false;
    let answer: unknown;
    try {
      answer = await this.connection!.rpc.call('turn/start', {
        threadId: this.threadId, clientUserMessageId: message.uuid, input: inputOf(message), ...settings,
      });
    } catch (error) {
      if (!(error instanceof RpcError)) return;
      this.queue.shift();
      const text = failureText({ error: { message: error.message, details: null } });
      this.emit({ type: 'notice', row: noticeRow(this.newId(), text, now()) });
      await this.endTurn(text);
      return;
    }
    this.queue.shift();
    if (changed) this.emit({ type: 'ready', model: this.model });
    const started = readTurn(record(answer)?.turn);
    if (started) this.turnStarted(started.id);
  }

  private noteOwn({ own, uuid }: Outgoing): void {
    if (own) this.ownMessages.add(uuid);
  }

  /** Heard twice, from the answer to `turn/start` and as a notification, in either order. */
  private turnStarted(id: string): void {
    if (this.turnId === id || this.endedTurn === id) return;
    this.turnId = id;
    this.emit({ type: 'turnRunning' });
    this.moved();
  }

  private onNotification(method: string, params: unknown): void {
    if (this.closed) return;
    const about = notification(method, params);
    // A thread beside this one is a subagent's, which is not shown yet.
    if (!about || about.threadId !== this.threadId) return;
    switch (about.method) {
      case 'turn/started':
        this.turnStarted(about.turn.id);
        return;
      case 'turn/completed':
        void this.turnCompleted(about.turn);
        return;
      case 'item/started':
        this.itemStarted(about.item);
        return;
      case 'item/completed':
        this.itemCompleted(about.item);
        return;
      case 'item/agentMessage/delta':
        this.write(about.itemId, 'assistant', about.method, 0, about.delta);
        return;
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        this.write(about.itemId, 'thinking', about.method, about.part, about.delta);
        return;
      case 'thread/tokenUsage/updated':
        this.used = about.used;
        this.window = about.window ?? this.window;
        // Between turns it is what a resumed conversation already holds.
        if (this.turnId === null) this.tellUsage();
        return;
      case 'serverRequest/resolved':
        this.withdraw(about.requestId);
    }
  }

  private tellUsage(): void {
    if (this.used !== null) this.emit({ type: 'contextUsed', tokens: this.used });
    this.used = null;
  }

  private async turnCompleted(turn: Turn): Promise<void> {
    this.cutStreams();
    this.dropAsks();
    this.askedItems.clear();
    // What a turn cut short left open gets no end of its own. After one that
    // ended well, a command can still be running, and ends later.
    if (turn.status !== 'completed') {
      this.items.clear();
      this.shownCalls.clear();
      this.servedCalls.clear();
    }
    const failed = failureRow(turn, now());
    if (failed) this.emit({ type: 'notice', row: failed });
    this.endedTurn = turn.id;
    await this.endTurn(failed?.text ?? null);
  }

  private async endTurn(error: string | null): Promise<void> {
    const modelUsage = this.model !== null && this.window !== null ? { [this.model]: { contextWindow: this.window } } : {};
    this.emit({ type: 'turnResult', usage: {}, modelUsage });
    this.tellUsage();
    // What waits starts the next turn at once: the session does not ask for
    // what it already has.
    const more = this.queue.length > 0;
    if (more) this.emit({ type: 'busy', busy: true });
    if (!this.closed) await this.host.emit({ type: 'turnEnded', error, loginLost: false });
    this.turnId = null;
    this.moved();
    // Not awaited: the next turn is started by whoever waits for this one's end.
    if (more) {
      void this.until(() => this.turnId !== null || (!this.sending && this.queue.length === 0))
        .then(() => this.emit({ type: 'busy', busy: false }));
    }
  }

  private itemStarted(item: ThreadItem): void {
    if (item.type === 'agentMessage' || item.type === 'reasoning' || item.type === 'userMessage') {
      // Text that was still being written is not finished any more: Codex
      // drops it for a message that came, or for another try after a lost connection.
      this.cutStreams();
      return;
    }
    this.items.set(item.id, item);
    this.moved();
    // What it looks for is known only once it is over.
    if (item.type === 'webSearch') return;
    this.showCalls(rowsOf(item, { now: now() }).calls);
  }

  private itemCompleted(item: ThreadItem): void {
    this.items.delete(item.id);
    this.servedCalls.delete(item.id);
    if (item.type === 'userMessage') {
      this.cutStreams();
      // The user's own messages are the Runner's to show, but one it does not know of.
      if (item.clientId === null || !this.ownMessages.delete(item.clientId)) return;
    }
    const streamed = this.streams.delete(item.id);
    const { calls, outcome } = rowsOf(item, { images: this.host.images, now: now() });
    this.showCalls(calls);
    if (outcome.length > 0) this.emit({ type: 'message', agent: null, rows: outcome });
    if (streamed) this.emit({ type: 'stream', agent: null, at: 'end' });
    const settled = calls.flatMap(({ id }) => (this.shownCalls.delete(id) ? [id] : []));
    if (settled.length > 0) this.emit({ type: 'toolCalls', opened: [], settled });
  }

  private showCalls(rows: ChatMessage[]): void {
    const fresh = rows.filter(({ id }) => !this.shownCalls.has(id));
    if (fresh.length === 0) return;
    const opened = fresh.map(({ id }) => id);
    for (const id of opened) this.shownCalls.add(id);
    this.emit({ type: 'toolCalls', opened, settled: [] });
    this.emit({ type: 'message', agent: null, rows: fresh });
  }

  private write(id: string, role: Stream['role'], source: string, part: number, delta: string): void {
    let stream = this.streams.get(id);
    if (!stream) {
      stream = { role, text: '', source, part };
      this.streams.set(id, stream);
      this.emit({ type: 'stream', agent: null, at: 'start' });
    }
    // A model that shows its reasoning sends it beside the summary; the row is one of them.
    if (stream.source !== source) return;
    const text = part !== stream.part && stream.text !== '' ? REASONING_BREAK + delta : delta;
    stream.part = part;
    this.emit({ type: 'delta', agent: null, id, role, offset: stream.text.length, text });
    stream.text += text;
  }

  /** What is still being written will not be finished. It stays on screen, marked, as Codex keeps none of it. */
  private cutStreams(): void {
    if (this.streams.size === 0) return;
    const rows = [...this.streams].map(([id, { role, text }]): ChatMessage => ({ id, role, text, timestamp: now(), cutOff: true }));
    this.streams.clear();
    this.emit({ type: 'message', agent: null, rows });
    this.emit({ type: 'stream', agent: null, at: 'end' });
  }

  private onRequest(method: string, params: unknown, requestId: string | number): Promise<unknown> | null {
    const about = ask(method, params);
    if (!about) return method === 'mcpServer/elicitation/request' ? Promise.resolve(NO_FORM) : null;
    if (this.closed) return Promise.resolve(answerTo(about, { allowed: false, message: '' }));
    if (this.isOwnTool(about)) return Promise.resolve(answerTo(about, { allowed: true }));
    let settle: Parked['settle'] = () => {};
    const answer = new Promise<unknown>((resolve) => { settle = resolve; });
    this.asks.push({ ask: about, requestId, answer, settle, withdrawn: new AbortController() });
    void this.askNext();
    return answer;
  }

  /**
   * Whether the ask is for a tool of Orbital's own that needs no card. Not by
   * the server's name alone, which anything in the user's configuration could
   * have: the session has to have been given its server, and the call to be
   * one Codex is making on it.
   */
  private isOwnTool(about: Ask): boolean {
    if (about.kind !== 'mcpTool' || !this.toolServer || about.threadId !== this.threadId) return false;
    if (about.server !== this.toolServer.name || about.environmentId !== null) return false;
    const item = this.itemOf(about);
    return item?.type === 'mcpToolCall' && item.pluginId === null && item.environmentId === null &&
      this.toolServer.needsNoCard(about.tool);
  }

  /**
   * The id of the row a call of Orbital's tools has. The call comes over HTTP
   * and its item over stdio, so either can be first.
   */
  private async callIdOf({ name, args }: ToolServerCall): Promise<string | undefined> {
    const find = () => [...this.items.values()].find((item) =>
      item.type === 'mcpToolCall' && item.server === this.toolServer?.name && item.tool === name &&
      !this.servedCalls.has(item.id) && isDeepStrictEqual(item.arguments ?? {}, args ?? {}));
    await this.until(() => find() !== undefined, CALL_ID_MS);
    const id = find()?.id;
    if (id !== undefined) this.servedCalls.add(id);
    return id;
  }

  /** The item an ask is about. One for an MCP call names no item, so it is known by what it calls. */
  private itemOf(about: Ask): ThreadItem | undefined {
    if (about.kind !== 'mcpTool') return this.items.get(about.itemId);
    return [...this.items.values()].find((item) =>
      item.type === 'mcpToolCall' && item.server === about.server && item.tool === about.tool &&
      !this.askedItems.has(item.id) && isDeepStrictEqual(item.arguments, about.params));
  }

  /** Puts the next ask to the user. Codex sends several at once, and the Runner parks one. */
  private async askNext(): Promise<void> {
    if (this.asking) return;
    const parked = this.asks.shift();
    if (!parked) return;
    const { ask: about, settle, withdrawn, answer } = parked;
    const item = this.itemOf(about);
    const question = questionOf(about, item);
    if (!question) {
      settle(answerTo(about, { allowed: false, message: '', byUser: true }));
      void this.askNext();
      return;
    }
    this.asking = parked;
    const { call, ...shown } = question;
    // The card sits at the row of its call. An ask about none that is on
    // screen, or a second one about the same, brings its own.
    const itsRow = item !== undefined && this.shownCalls.has(item.id) && !this.askedItems.has(item.id);
    const id = itsRow ? item.id : `ask:${this.newId()}`;
    if (item) this.askedItems.add(item.id);
    if (!itsRow) this.emit({ type: 'message', agent: null, rows: [callRow({ ...call, id }, now())] });
    const result: DecisionResult = await this.host.decide({
      id, kind: 'permission', ...shown, signal: withdrawn.signal,
      agent: about.threadId === this.threadId ? null : { call: () => null },
    });
    if (!itsRow) {
      const text = result.allowed ? 'Allowed.' : 'Declined.';
      this.emit({ type: 'message', agent: null, rows: [resultRow(id, now(), { text, isError: !result.allowed })] });
    }
    this.asking = null;
    if (withdrawn.signal.aborted) {
      // Codex went on without the answer, and so does the session.
      if (this.turnId !== null && this.turnId !== this.endedTurn) this.emit({ type: 'turnRunning' });
    } else {
      settle(answerTo(about, result));
      if (!result.allowed && !result.byUser) this.dropAsks();
      if (!result.allowed && result.reason !== undefined) {
        this.queue.unshift({ text: result.reason, images: [], uuid: randomUUID(), own: true });
        // Codex reads the no first, then why.
        void answer.then(() => this.flush());
      }
    }
    void this.askNext();
  }

  private withdraw(requestId: string | number): void {
    const at = this.asks.findIndex((parked) => parked.requestId === requestId);
    if (at >= 0) this.asks.splice(at, 1);
    if (this.asking?.requestId === requestId) this.asking.withdrawn.abort();
  }

  /** Nothing asked so far will be answered any more. */
  private dropAsks(): void {
    for (const { ask: about, settle } of this.asks.splice(0)) settle(answerTo(about, { allowed: false, message: '' }));
    this.asking?.withdrawn.abort();
  }

  private newId(): string {
    return `${this.start.sessionId}:${this.host.nextSeq()}:0`;
  }
}

const now = () => new Date().toISOString();

function inputOf({ text, images }: UserTurn): UserInput[] {
  return [
    ...(text !== '' ? [{ type: 'text' as const, text, text_elements: [] as [] }] : []),
    ...images.map(({ mediaType, base64 }) => ({ type: 'image' as const, url: `data:${mediaType};base64,${base64}` })),
  ];
}
