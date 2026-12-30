import { randomUUID } from 'node:crypto';
import type { CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { CONTEXT_REPORT_TIMEOUT_MS } from '@orbital/shared/contextReport';
import { readEventUsage, readRateLimitInfo } from '../../limits/logic.js';
import type { LaunchingCall } from '../../transcript/backgroundTasks.js';
import {
  AUTHENTICATION_FAILED, designLoginLine, isDesignSyncTool, noticeFromSdkMessage, stopHookCancelledNotice, textOfContent,
} from '../../transcript/notices.js';
import { isInterruptMarker, type TranscriptEntry } from '../../transcript/parser.js';
import { TASK_EVENT_SUBTYPES, type TaskEvent } from '../../transcript/subagents.js';
import type { ChatMessage, PermissionMode } from '../../types.js';
import type {
  DriverEvent, DriverHost, DriverSession, DriverStart, McpControls, SessionCommand, SimulatedCompactionOutcome,
  TakenContextReport, UserTurn,
} from '../types.js';
import { shapeCommands } from './commands.js';
import { CompactionReader } from './compaction.js';
import { askContextReport, contextUsedFromAssistantUsage, measureContextUsed } from './contextUsage.js';
import { decisionRequest, permissionResult } from './decisions.js';
import { HOOK_EVENT_SUBTYPES, SessionHooks } from './hooks.js';
import { InputStream, userMessage } from './input.js';
import { mcpControls } from './mcp.js';
import { sdkToChatMessages } from './messages.js';
import { queryOptions, type OptionsContext } from './options.js';
import { rewindRefusal } from './rewind.js';
import type { QueryFn, SdkQuery } from './sdk.js';
import { StreamFold } from './stream.js';
import { TaskCalls } from './tasks.js';

/** When a frame was written, or, where it does not say, when it was read. */
function timeOf(msg: any): string {
  return typeof msg.timestamp === 'string' ? msg.timestamp : new Date().toISOString();
}

function uuidOf(msg: any): { uuid?: string } {
  return typeof msg.uuid === 'string' ? { uuid: msg.uuid as string } : {};
}

/** One query of the Claude Agent SDK, read message by message and told to the Runner as events. */
export class ClaudeSession implements DriverSession {
  readonly exited: Promise<void>;
  readonly mcp: McpControls;
  private readonly sessionId: string;
  /**
   * The live query handle — the object `queryFn` returned. It is both the
   * message stream `pump()` drains and the control channel `interrupt`,
   * `setModel` and `supportedCommands` travel on, which is why it is kept per
   * session rather than consumed and forgotten.
   */
  private readonly query: SdkQuery;
  private readonly input = new InputStream();
  private readonly hooks: SessionHooks;
  private readonly stream: StreamFold;
  private readonly compaction: CompactionReader;
  private readonly tasks: TaskCalls;
  /** The Runner let the session go (`close`). */
  private closed = false;
  /** The query's iterator has ended, by itself or by throwing. */
  private finished = false;
  /** A truncating resume still waiting for `init` or a refusal. */
  private rewindPending: boolean;
  /** The CLI refused this session's rewind: the error its iterator throws next is not a failure. */
  private rewindRefused = false;
  /**
   * The window reading from the most recent main-loop API call of the turn in
   * flight — the fallback the turn's end uses when the CLI cannot answer
   * `get_context_usage`.
   *
   * The LATEST reading, never a running total: a streaming response arrives
   * as several assistant messages sharing one `message.id`, each carrying a
   * later `usage` for the SAME request, and consecutive requests each re-read
   * the whole conversation from cache. Adding any of that up is the bug this
   * field exists to avoid. Cleared when a turn ends or a compaction lands, so
   * a turn that measures nothing reports nothing rather than re-reporting the
   * turn before it.
   */
  private lastCall: number | null = null;
  /** The `error` of the main loop's latest assistant frame this turn, or null. */
  private turnError: string | null = null;
  /** The main loop's DesignSync calls this turn, by tool_use id. */
  private designCalls = new Set<string>();
  /** The session's command list once asked for (or pushed), `null` until then. */
  private commandList: SessionCommand[] | null = null;
  /**
   * The MCP servers `system/init` listed — the last known list, which
   * `mcp.servers` answers from when the live query cannot be asked.
   */
  private mcpSnapshot: unknown[] | null = null;

  constructor(
    start: DriverStart,
    private readonly host: DriverHost,
    ctx: Omit<OptionsContext, 'canUseTool'> & { queryFn: QueryFn; hookNoticeAfterMs?: number },
  ) {
    this.sessionId = start.sessionId;
    this.rewindPending = start.rewind !== undefined;
    this.hooks = new SessionHooks({
      cwd: start.cwd, claudeDir: ctx.claudeDir, noticeAfterMs: ctx.hookNoticeAfterMs,
      newNoticeId: () => this.newRowId(),
      report: (hold) => this.emit({ type: 'held', hold }),
    });
    this.stream = new StreamFold((index) => this.newRowId(index), (event) => this.emit(event));
    this.compaction = new CompactionReader({
      turnPrompt: () => host.turnPrompt(),
      newRowId: () => this.newRowId(),
      emit: (event) => this.emit(event),
    });
    this.tasks = new TaskCalls((toolUseId, path) => this.emit({ type: 'taskOutput', toolUseId, path }));
    this.query = ctx.queryFn({
      prompt: this.input.messages(),
      options: queryOptions(start, { ...ctx, canUseTool: this.canUseTool }),
    });
    this.mcp = mcpControls(this.query, () => this.mcpSnapshot);
    this.exited = this.pump();
  }

  send(turn: UserTurn): void {
    this.input.push(userMessage(this.sessionId, turn));
  }

  async interrupt({ stopping = false }: { stopping?: boolean } = {}): Promise<void> {
    if (!stopping) this.hooks.interrupted();
    await this.query.interrupt?.();
    if (!stopping) this.designCalls.clear();
  }

  /**
   * Cancels the main loop's `Stop` hooks, not an answer (spec
   * 2026-10-31-message-beats-stop-hook-design). The CLI answers with a
   * `cancelled` `hook_response`, its interrupt marker and the turn's
   * `result`; a message waiting behind the hooks then runs at once, and the
   * hooks run again at that turn's end, against the state it leaves.
   */
  async cancelHold(): Promise<void> {
    const { notice } = this.hooks;
    // Nothing changes before it went through: refused, the hooks run on
    // under their notice, and Cancel can be pressed again.
    await this.query.interrupt?.();
    if (this.closed) return;
    // The CLI's answer to it may already have let the hooks go.
    if (notice !== null && this.hooks.notice === notice) this.hooks.cancelStop();
  }

  close(): void {
    if (this.closed) return;
    // A mark still waiting for its summary goes out as it is, while the
    // session is still this one's.
    this.compaction.releaseHeld();
    this.hooks.dispose();
    if (!this.finished) this.input.end();
    this.closed = true;
  }

  kill(): void {
    this.query.close?.();
  }

  async setModel(model: string): Promise<void> {
    await this.query.setModel?.(model);
  }

  async setMode(mode: PermissionMode): Promise<void> {
    await this.query.setPermissionMode?.(mode);
  }

  /**
   * Cached, and *replaced* whenever the CLI pushes a new list
   * (`system/commands_changed`), which is what keeps a skill discovered
   * mid-session from needing a re-ask.
   */
  async commands(): Promise<SessionCommand[] | null> {
    if (this.commandList) return this.commandList;
    // A CLI too old to know the control request answers "unknown", not an error.
    if (!this.query.supportedCommands) return null;
    let raw: unknown[];
    try {
      raw = await this.query.supportedCommands();
    } catch {
      return null;
    }
    if (!Array.isArray(raw)) return null;
    // A push that landed while this request was in flight is newer than it, so
    // it keeps the cache.
    this.commandList ??= shapeCommands(raw);
    return this.commandList;
  }

  contextReport(): Promise<TakenContextReport> {
    return askContextReport(this.query, CONTEXT_REPORT_TIMEOUT_MS);
  }

  async stopTask(taskId: string): Promise<boolean> {
    if (!this.query.stopTask) return false;
    await this.query.stopTask(taskId);
    return true;
  }

  launchingCall(toolUseId: string): LaunchingCall | undefined {
    return this.tasks.launchingCall(toolUseId);
  }

  simulateCompaction(outcome: SimulatedCompactionOutcome, seconds: number, preTokens: number | null): void {
    void this.compaction.simulate(
      (msg) => this.handle({ session_id: this.sessionId, uuid: randomUUID(), ...msg }),
      outcome, seconds, preTokens,
    );
  }

  /** What the CLI blocks on while it waits for a human. */
  private canUseTool: CanUseTool = async (toolName, input, opts) =>
    permissionResult(await this.host.decide(
      decisionRequest(toolName, input, opts, (agentId) => this.tasks.dispatchingCall(agentId)),
    ));

  /** For every event but `turnEnded`, which `onResult` awaits. */
  private emit(event: Exclude<DriverEvent, { type: 'turnEnded' }>): void {
    void this.host.emit(event);
  }

  private newRowId(index = 0): string {
    return `${this.sessionId}:${this.host.nextSeq()}:${index}`;
  }

  /** Drains the SDK's message stream until it ends. */
  private async pump(): Promise<void> {
    let failure: { error: unknown } | null = null;
    try {
      for await (const msg of this.query) await this.handle(msg);
    } catch (error) {
      // A refused rewind is not a failed session: the refusal went to whoever
      // holds the rewind, which records it (spec 2026-09-29-rewind-design §
      // Runner). The iterator throws the refusal's text after its `result`,
      // or instead of it.
      const refusal = this.rewindPending ? rewindRefusal(error instanceof Error ? error.message : error) : null;
      if (refusal) this.refuseRewind(refusal);
      if (!this.rewindRefused) failure = { error };
    }
    this.finished = true;
    this.emit({ type: 'exited', failure });
  }

  /** The CLI refused the session's truncating resume. Said once. */
  private refuseRewind(message: string): void {
    this.rewindPending = false;
    this.rewindRefused = true;
    this.emit({ type: 'rewindRefused', message });
  }

  /**
   * One SDK message, as `pump()` hands it over. Its own method so the dev
   * compaction simulation can feed fake messages through the very same path
   * (spec 2026-09-28-context-compaction-design § Dev simulation).
   */
  private async handle(msg: any): Promise<void> {
    // A stopped process can still be flushing frames when a revive starts
    // a new session under the same id; everything told to the Runner below
    // would land on that new session. Once the Runner has let this one go,
    // the stream is drained unread.
    if (this.closed) return;
    // A truncating resume the CLI will not do is answered before `init`, by
    // a result nothing else should read as a turn (spec
    // 2026-09-29-rewind-design § Runner). Checked ahead of the id guard: the
    // CLI has not loaded the session it refuses.
    if (this.rewindPending && msg?.type === 'result' && msg.subtype === 'error_during_execution') {
      const refusal = rewindRefusal(Array.isArray(msg.errors) ? msg.errors[0] : null);
      if (refusal) {
        this.refuseRewind(refusal);
        return;
      }
    }
    // Every CLI message names the session it belongs to. Anything wearing
    // a different id (a stray from another session) is not ours to
    // publish; messages with no id at all are stream-level noise.
    if (msg?.session_id !== this.sessionId) return;
    // Ahead of the held compaction below: this frame says nothing about the
    // conversation, so it must not be what publishes the mark early.
    if (msg.type === 'system' && msg.subtype === 'session_state_changed') {
      if (msg.state === 'idle' || msg.state === 'running' || msg.state === 'requires_action') {
        this.emit({ type: 'busy', busy: msg.state === 'running' });
      }
      return;
    }
    // The same: a compaction's own hooks (`PreCompact`, `SessionStart:compact`)
    // can land between its boundary and its summary.
    if (msg.type === 'system' && HOOK_EVENT_SUBTYPES.has(msg.subtype)) {
      this.hooks.onEvent(msg);
      return;
    }
    if (this.compaction.beforeFrame(msg)) return;
    switch (msg.type) {
      case 'system':
        this.onSystem(msg);
        return;
      // The plan's usage, as the CLI hears it per request.
      case 'rate_limit_event': {
        const read = readRateLimitInfo(msg.rate_limit_info);
        this.emit({
          type: 'limit',
          rejected: read === 'allowed' ? null : read,
          usage: readEventUsage(msg.rate_limit_info),
        });
        return;
      }
      // The answer as it is written — the main loop's, or a subagent's, each
      // folded apart (spec: 2026-09-24-streaming-output-design § 1).
      case 'stream_event': {
        if (!msg.event) return;
        const agent: string | null = msg.parent_tool_use_id ?? null;
        this.stream.onEvent(msg.event, agent);
        // The first frame of a turn, ahead of any complete message — the same
        // edge `onMainMessage` marks, moved earlier. A subagent's message is
        // not this edge, as its complete frames are not.
        if (msg.event.type === 'message_start' && agent === null) this.emit({ type: 'turnRunning' });
        return;
      }
      case 'assistant':
      case 'user':
        // Main loop and subagents alike: a background task a subagent starts
        // reaches this session's stream and is listed under it (spec
        // 2026-09-28-background-tasks-design, Out of scope).
        this.tasks.noteLaunches(msg);
        if (msg.parent_tool_use_id == null) this.onMainMessage(msg);
        else this.onSubagentMessage(msg, msg.parent_tool_use_id);
        return;
      case 'result':
        await this.onResult(msg);
    }
  }

  private onSystem(msg: any): void {
    if (msg.subtype === 'status') {
      this.compaction.onStatus(msg);
      return;
    }
    if (msg.subtype === 'init') {
      // The turn is running, so the CLI took the truncating resume: a refusal
      // always comes before this.
      this.rewindPending = false;
      if (Array.isArray(msg.mcpServers)) this.mcpSnapshot = msg.mcpServers;
      this.emit({ type: 'ready', model: typeof msg.model === 'string' ? msg.model : null });
      return;
    }
    // A task's life — a subagent's or a background task's — as the CLI
    // reports it; the tool blocks cannot tell when one ends (`onTaskEvent`).
    if (TASK_EVENT_SUBTYPES.has(msg.subtype)) {
      this.tasks.noteTask(msg);
      this.emit({ type: 'task', event: msg as TaskEvent });
      return;
    }
    // A compaction just rewrote the context, so the last `result`'s token
    // count is history — this is what makes the map's arc shrink after a
    // `/compact` instead of sitting full until the next turn ends
    // (spec `context-fill-arc`). The SDK's `post_tokens` is optional;
    // without it the reading is cleared rather than left stale.
    if (msg.subtype === 'compact_boundary') {
      // The calls before the boundary measured a conversation that no
      // longer exists, so they must not outlive it as this turn's
      // fallback and overwrite `post_tokens` when the turn ends.
      this.lastCall = null;
      this.compaction.onBoundary(msg);
      return;
    }
    // A fire-and-forget push of the whole command list after a mid-session
    // change (a skill discovered as the agent moves into a subdirectory).
    // The SDK's instruction is to REPLACE the cached list with it, so that
    // is what this does — a re-ask would return the same thing anyway.
    if (msg.subtype === 'commands_changed') {
      if (Array.isArray(msg.commands)) this.commandList = shapeCommands(msg.commands);
      return;
    }
    // The CLI speaking for itself: `local_command_output` and the loop's
    // `informational` banner. Neither is a turn, so neither touches the
    // session's status or its context reading — they are rows and nothing
    // else. Every OTHER `system` subtype falls through unread.
    const row = noticeFromSdkMessage(msg, this.newRowId());
    if (row) this.emit({ type: 'notice', row });
  }

  /** One complete `assistant` or `user` frame of the main loop. */
  private onMainMessage(msg: any): void {
    const answer = msg.type === 'assistant';
    this.noteToolCalls(msg);
    if (answer) {
      // The model answering means a waiting message's turn runs. And no Stop
      // hook runs once it answers again: one whose `hook_response` never came
      // must not hold the session as if it did. Said in this order, so that
      // letting the hooks go hands nothing over.
      this.emit({ type: 'answering' });
      this.hooks.endStop();
      this.turnError = typeof msg.error === 'string' ? msg.error : null;
    }
    // A main-loop frame means the turn is running, whoever started it.
    // Orbital used to learn that only from its own `send()`, so every
    // turn the CLI starts by ITSELF — a background agent reporting
    // back, a queued message, a hook — streamed a whole answer while
    // the map still said NEEDS INPUT. Subagent frames
    // (`parent_tool_use_id` set) are deliberately not this signal;
    // `hasLiveBackgroundWork` already speaks for them, and only the main
    // loop's own turn can be said to have ended.
    this.emit({ type: 'turnRunning' });
    // The CLI's interrupt marker right after a cancelled Stop hook: the
    // check was stopped, not a turn of the user's. Only the row changes —
    // the entry still reaches `onEntries` as the CLI wrote it — and the
    // parser makes the same row on a reload.
    const cancelled = this.hooks.takeCancelled();
    if (cancelled && !answer && isInterruptMarker(textOfContent(msg.message?.content).trim())) {
      this.emit({ type: 'entry', entry: msg as TranscriptEntry });
      this.emit({ type: 'notice', row: { ...stopHookCancelledNotice(this.newRowId(), timeOf(msg)), ...uuidOf(msg) } });
      return;
    }
    // A slash command the CLI answered by itself arrives as a SYNTHETIC
    // assistant frame — `message.model` is the literal `<synthetic>`
    // and `message.usage` is all zeros — with the answer in its text
    // blocks and `local_command_source` beside them. Publishing it as
    // an assistant turn would draw a model divider around a model that
    // does not exist, feed the context arc's fallback a zero, and hand
    // the auto-titler a page of `/context` output; a reload, which
    // rebuilds the same answer from the transcript file, would then
    // disagree with the live view about what kind of row it is. So it
    // becomes the same notice on both paths and stops here — before
    // the usage capture, `onEntries` and the ordinary publish, and
    // after the turn edge above, which is real: the turn did run.
    if (this.answeredLocally(msg)) return;
    // A turn that failed on the login is the CLI's synthetic assistant
    // frame too, `error: "authentication_failed"`: a `login_lost` notice
    // that offers the login, not an assistant message — the transcript
    // parser makes the same row on a reload (spec
    // 2026-10-21-log-in-from-orbital-design § 3 Recognising it).
    if (answer && msg.error === AUTHENTICATION_FAILED) {
      this.emit({
        type: 'loginLost', kind: 'claude', text: textOfContent(msg.message?.content), timestamp: timeOf(msg), ...uuidOf(msg),
      });
      return;
    }
    // How big the conversation was when this call ran — kept as the
    // turn's fallback reading. Only the main loop's own calls: a
    // subagent fills a window of its own, which is not this session's.
    if (answer) this.lastCall = contextUsedFromAssistantUsage(msg.message?.usage) ?? this.lastCall;
    // The SDK's `isSynthetic` is the transcript's `isMeta` under
    // another name; restoring it keeps a skill body or an image
    // note out of whatever reads these as transcript entries.
    const entry = (!answer && msg.isSynthetic === true ? { ...msg, isMeta: true } : msg) as TranscriptEntry;
    this.emit({ type: 'entry', entry });
    this.emitMainRows(this.rowsOf(msg, null));
  }

  /**
   * One complete frame of a subagent. Before `forwardSubagentText` it
   * mattered little where these went, because a subagent's
   * tool_use/tool_result blocks look harmless enough on `session:<id>` — but
   * they vanish on reload (`entriesToMessages` skips `isSidechain` entries),
   * so live and reloaded transcripts of the same session disagreed. Now that
   * the SDK also forwards a subagent's prose and thinking, publishing it
   * there unchanged would flood the parent with the whole nested
   * conversation instead of the one line it used to get from the tool's own
   * `tool_result`. So its rows name the subagent, and it is no `entry` at
   * all (spec `2026-09-22-subagent-transcript-panel-design.md` § "The bug
   * this uncovers" and § 2).
   */
  private onSubagentMessage(msg: any, agent: string): void {
    if (this.answeredLocally(msg)) return;
    this.tasks.noteNested(msg, agent);
    const rows = this.rowsOf(msg, agent);
    this.stream.dropClaimed(agent);
    this.emit({ type: 'message', agent, rows });
  }

  /** A command the CLI answered by itself, told as a notice. False when `msg` is no such answer. */
  private answeredLocally(msg: any): boolean {
    const row = noticeFromSdkMessage(msg, this.newRowId());
    if (!row) return false;
    // Stamped as the file entry is, so the live row carries the time
    // its reload does (and the /context report says when it was taken).
    this.emit({ type: 'notice', row: row.timestamp ? row : { ...row, timestamp: new Date().toISOString() } });
    return true;
  }

  private rowsOf(msg: any, agent: string | null): ChatMessage[] {
    return sdkToChatMessages(msg, () => this.host.nextSeq(), this.host.images, this.stream.idFor(agent, msg));
  }

  /** The main loop's rows, with the notice of a lost Claude Design login right after the row that says it. */
  private emitMainRows(rows: ChatMessage[]): void {
    let from = 0;
    rows.forEach((row, i) => {
      const text = this.designLoginLost(row);
      if (text === null) return;
      this.emit({ type: 'message', agent: null, rows: rows.slice(from, i + 1) });
      this.emit({ type: 'loginLost', kind: 'design', text, timestamp: row.timestamp });
      from = i + 1;
    });
    // Also when it became no row at all: it still ends what was streamed.
    if (from === 0 || from < rows.length) this.emit({ type: 'message', agent: null, rows: rows.slice(from) });
  }

  /**
   * What a main-loop row that is a DesignSync failure naming `/design-login`
   * says — the row itself stays as it is (spec
   * 2026-10-21-log-in-from-orbital-design § 3 Recognising it). Null for any
   * other row.
   */
  private designLoginLost(row: ChatMessage): string | null {
    if (row.role === 'tool_use') {
      if (isDesignSyncTool(row.toolName) && row.toolUseId) this.designCalls.add(row.toolUseId);
      return null;
    }
    if (row.role !== 'tool_result' || row.isError !== true || !row.toolUseId || !this.designCalls.has(row.toolUseId)) return null;
    return designLoginLine(row.text ?? '');
  }

  /** The tool calls one main-loop frame opens, and those it brings the result of. */
  private noteToolCalls(msg: any): void {
    const content = msg.message?.content;
    if (!Array.isArray(content)) return;
    const opened: string[] = [];
    const settled: string[] = [];
    for (const block of content) {
      if (msg.type === 'assistant' && block?.type === 'tool_use' && typeof block.id === 'string') {
        opened.push(block.id);
      } else if (msg.type === 'user' && block?.type === 'tool_result') {
        settled.push(block.tool_use_id);
      }
    }
    if (opened.length > 0 || settled.length > 0) this.emit({ type: 'toolCalls', opened, settled });
  }

  private async onResult(msg: any): Promise<void> {
    // No hook of a turn outlives its result; a message waiting behind them runs next.
    this.hooks.endStop();
    this.hooks.endAll();
    this.hooks.takeCancelled();
    this.emit({ type: 'turnResult', usage: msg.usage ?? {}, modelUsage: msg.modelUsage });
    // How full the window is now (spec `context-fill-arc`). Deliberately
    // NOT `msg.usage`, which is the turn's billing total across every
    // request it made — see `contextUsedFromAssistantUsage`. Consumes
    // `lastCall` either way: each turn measures itself, and a turn with
    // nothing to measure must stay silent rather than re-report the previous
    // turn's figure as if it were new.
    const { lastCall } = this;
    this.lastCall = null;
    const { tokens, compactWindow } = await measureContextUsed(this.query, lastCall);
    if (compactWindow !== null) this.emit({ type: 'compactWindow', tokens: compactWindow });
    if (tokens !== null) this.emit({ type: 'contextUsed', tokens });
    const error = this.turnError;
    this.turnError = null;
    this.designCalls.clear();
    await this.host.emit({ type: 'turnEnded', error, loginLost: error === AUTHENTICATION_FAILED });
    this.compaction.turnEnded();
  }
}
