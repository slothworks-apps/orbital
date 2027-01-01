import type { Crossing } from '@orbital/shared/crossing';
import type { LiveHookNotice } from '@orbital/shared/hookNotice';
import type { Capabilities, ProviderModel, ProviderProgram, ProviderStatus } from '@orbital/shared/providers';
import type { ToolAction } from '@orbital/shared/toolActions';
import type { ImageWriter } from '../images/store.js';
import type { EventUsage, LimitWindow, RejectedLimit } from '../limits/logic.js';
import type { McpConfigSnapshot } from '../mcp/claudeJson.js';
import type { ControlCall } from '../runner/controlTools.js';
import type { SessionKeeper } from '../runner/sessionsTools.js';
import type { Spawner } from '../runner/spawnTool.js';
import type { LaunchingCall } from '../transcript/backgroundTasks.js';
import type { TranscriptEntry } from '../transcript/parser.js';
import type { TaskEvent } from '../transcript/subagents.js';
import type { ChatMessage, ContextReport, LoginKind, McpServerRow, PermissionMode } from '../types.js';
import type { DriverModes } from './modes.js';
import type { IssuedToolServer, ToolServerOptions } from './toolServer.js';
import type { SessionTools } from './tools.js';

/**
 * What a provider of agents is to the Runner (adr
 * a-provider-is-a-driver-under-one-runner). The driver turns its agent's
 * stream into `DriverEvent`s and the user's side into its agent's input. The
 * Runner keeps everything that is true of a session whatever runs in it: its
 * status, which turn is whose, sleep, what is parked on the user, and what is
 * published.
 *
 * Events are a synchronous call (`DriverHost.emit`), not an `AsyncIterable`.
 * Each effect of one agent message is ordered against the others, and a
 * status that `runner.status()` reads is settled before the message after it
 * is read; through an async queue every event would land some ticks later,
 * with a `send()`, an interrupt or a timer free to slip in between. The one
 * event the driver waits for is `turnEnded`: the Runner may have to record a
 * usage limit before it settles, and nothing the agent says next may be read
 * until it has.
 */

export interface ProviderDriver {
  /** What `sessions.provider` names. */
  readonly id: string;
  /** What the user knows it as. */
  readonly name: string;
  /** The tool its agent asks the user with, for the tip that names it; absent, it has none. */
  readonly questionTool?: string;
  /** The oldest version of the provider's program it works with; absent, it needs none. */
  readonly lowestVersion?: string;
  /**
   * Why nothing may be started on it, in a sentence for the user, or null
   * when it may. Switched off, its sessions are hidden (`HiddenSessions`). Absent: it cannot be.
   */
  off?(): string | null;
  /**
   * Whether a session can be started on it now, and with what. It can take as
   * long as the agent takes to start, so it is asked through
   * `ProviderAvailability`, which remembers. Never rejects. Absent: it always
   * can.
   */
  check?(): Promise<ProviderCheck>;
  /** Ends what the driver keeps running for itself: the server closes, or the provider was switched off. */
  dispose?(): void;
  /** These sessions were deleted: what the driver keeps of them beside the conversation goes. */
  forget?(sessionIds: readonly string[]): void;
  /**
   * What its sessions have, for the clients and the routes to go by. One named
   * after a member of `SessionControls` is true exactly when its sessions
   * have that member.
   */
  readonly capabilities: Capabilities;
  /** The permission modes its sessions run in. */
  readonly modes: DriverModes;
  /**
   * `SessionTools.writesOnly` holds from the start of the session's process to
   * its end, and for whole folders and files alone. Absent: each edit is asked
   * of `guardEdit` as it comes.
   */
  readonly fencesAtStart?: true;
  /** The conversations of its sessions, where the provider keeps them itself. Absent: Orbital reads the transcript file. */
  readonly history?: DriverHistory;
  /**
   * Asks the provider's model something on Orbital's own account: a name, a
   * summary, a review. It is written down nowhere, and what is asked reaches
   * no other provider. Never rejects.
   */
  helperQuery?(query: HelperQuery): Promise<HelperAnswer>;
  /**
   * The directory the provider's own programs use when nobody says otherwise:
   * the profile everybody has, made once the provider is switched on. Absent:
   * its sessions are in no profile.
   */
  defaultProfilePath?(): string;
  /** The accounts its sessions are paid by, one per profile. Absent: Orbital has its own ways for the provider's. */
  readonly account?: DriverAccount;
  /** The sessions people have in the provider's own programs. Absent: Orbital finds them by their transcript files. */
  readonly terminalSessions?: TerminalSessions;
  /** Starts the agent and returns at once: nothing is waited for, and no event comes before this returns. */
  start(start: DriverStart, host: DriverHost): DriverSession;
}

/**
 * The provider's login, which the provider performs and keeps: no member
 * takes or answers a key or a token. Every call rejects, with a sentence for
 * the user, where the provider cannot be asked.
 */
export interface DriverAccount {
  read(claudeDirId?: number): Promise<AccountState>;
  /**
   * Starts a login, which replaces the account there is once it succeeds, and
   * answers with the page to open. `elsewhere`: for a browser on another
   * device, with a code to type in. One that still runs in the profile is
   * cancelled. A session that runs keeps the account it began with until its
   * process is started again.
   */
  login(how?: { claudeDirId?: number; elsewhere?: boolean }): Promise<AccountLogin>;
  logout(claudeDirId?: number): Promise<void>;
  limits(claudeDirId?: number): Promise<AccountLimits>;
}

export interface AccountState {
  loggedIn: boolean;
  /** Without a login nothing runs. False for a provider set up to use a model of another's. */
  needed: boolean;
  email: string | null;
  /** For the user: `ChatGPT Plus`, `API key`; null where it is not known. */
  plan: string | null;
  /** The company's or the team's name the account is used in. */
  organization: string | null;
}

export interface AccountLogin {
  /** Can be opened again for as long as the login runs. */
  url: string;
  /** What to type in at `url`; null where the browser finishes it alone. */
  code: string | null;
  /** Never rejects. */
  done: Promise<LoginOutcome>;
  cancel(): void;
}

/** `error` is a sentence for the user. */
export type LoginOutcome = { ok: true; account: AccountState } | { ok: false; error: string };

export interface AccountLimits {
  /** False for an account without limits, or whose provider reports none: then there are no windows to show. */
  tracked: boolean;
  plan: string | null;
  windows: LimitWindow[];
}

/**
 * Sessions started without Orbital, which are shown and read
 * (`DriverHistory`) and never driven. One is taken over by starting a session
 * with its id as `providerSessionId`, or copied with `fork`. Only a copy works
 * while a program has it open: two that write to one conversation the
 * provider refuses, and the session that was to take it over fails and says so.
 */
export interface TerminalSessions {
  /**
   * All there are, or with `ids` these very ones, by the provider's id. A
   * session of Orbital's can be gone on with in a terminal: with `ids` it is
   * in it whatever its state, otherwise while a program has it open. What
   * Orbital runs itself at the moment never is.
   */
  list(of?: { claudeDirId?: number; ids?: string[] }): Promise<TerminalSession[]>;
  /**
   * Of these conversations, those a program still has open, and how each
   * stands (`TerminalSession`). Asked on a clock, since not every change is
   * told of (`watch`), so no process of the provider's is started for it.
   */
  stillOpen(of: { claudeDirId?: number; ids: string[] }): Promise<Map<string, { state: 'working' | 'open'; written: number | null }>>;
  /**
   * Says which conversations of a profile may have changed, `list` having what
   * became of them. An id it does not list is one of a subagent, or deleted.
   * Returns what ends the watch.
   */
  watch(claudeDirId: number | undefined, onChange: (providerSessionIds: string[]) => void): () => void;
}

export interface TerminalSession {
  providerSessionId: string;
  /** The name the user or the provider gave it. */
  name: string | null;
  /** Empty when nothing was said yet. */
  firstPrompt: string;
  cwd: string;
  model: string | null;
  /** Started by a script for one answer; nobody sits at it. */
  headless: boolean;
  /** ISO, both. */
  createdAt: string;
  updatedAt: string;
  /** `working`: a turn runs. `open`: a program has it and may go on with it. `closed`: it can be taken over. */
  state: 'working' | 'open' | 'closed';
  /**
   * How far it is written, which is another number once something was added:
   * what tells a turn that began and ended between two looks. Null where that
   * is not known, and for a closed one.
   */
  written: number | null;
}

export interface HelperQuery {
  prompt: string;
  /** In place of the agent's own. */
  systemPrompt?: string;
  /** Asks a copy of this conversation, by the provider's own id of it, which gains nothing itself. */
  copyOf?: string;
  /** Needs little: without a `model`, the provider's cheapest answers it, thinking as little as it can. */
  small?: boolean;
  model?: string;
  effort?: string;
  /** The folder it is about. Without `looksAround` nothing in it is read. */
  cwd?: string;
  /** It may run commands that change nothing and reach no network. Otherwise it has no tools at all. */
  looksAround?: boolean;
  /** The profile (`claude_dirs.id`) whose login it uses; absent, the provider's default. */
  claudeDirId?: number;
  signal?: AbortSignal;
}

/** The last thing the model said, or why there is no answer. */
export type HelperAnswer = { ok: true; text: string } | { ok: false; error: string };

export type ProviderCheck =
  & ({ status: 'ready'; models: ProviderModel[] | null } | { status: Exclude<ProviderStatus, 'ready' | 'off' | 'checking'>; message: string })
  /** The program that was asked, or found and not asked; absent or null, there is none. */
  & { program?: ProviderProgram | null };

export interface DriverHistory {
  /**
   * One page of a conversation, the newest without `before`, or with `until`
   * the newest before that place. Its rows wear the ids they had live, so a
   * page replaces what was streamed. A conversation the provider does not
   * have is an empty page that says so (`gone`).
   */
  page(of: ConversationRef, opts: { before?: string; turns: number; until?: string }): Promise<HistoryPage>;
  /** Where a rewind to the user message `uuid` cuts, or null for one that cannot be picked: a page marks those that can `rewindable`. */
  rewindPlace?(of: ConversationRef, uuid: string): Promise<RewindPlace | null>;
  /**
   * What every answer took, oldest first: what the `usage` events told, and
   * all that ran where Orbital did not see it. What a rewind or a fork left
   * behind was paid for and is in it; what a fork came with is the
   * original's. Null where the provider did not write it down, or has
   * nothing of the conversation.
   */
  usage?(of: ConversationRef): Promise<ResponseUsage[] | null>;
}

/** What one answer of a model took. */
export interface ResponseUsage {
  /** The same live and later, so an answer that comes twice counts once. */
  id: string;
  /** Who asked: the session itself, a subagent of it, or an agent of the provider's own that decides about its approvals. */
  by: 'session' | 'subagent' | 'reviewer';
  /** Which agent of it that was; absent for the session itself. */
  agent?: string;
  /** The provider's id of the turn. */
  turn: string | null;
  /** ISO. */
  at: string | null;
  model: string;
  /** Each token once, but for the reasoning, which is a part of the output. */
  tokens: { input: number; cachedInput: number; cacheWrite: number; output: number; reasoning: number };
  /**
   * USD, or null for a model without a price: then it is not known, and not
   * zero. `estimated`: counted from a public price list, not what is billed.
   */
  cost: { usd: number; estimated: boolean } | null;
}

/** A conversation the provider keeps, under both its names. */
export interface ConversationRef {
  sessionId: string;
  providerSessionId: string;
  /** The profile (`claude_dirs.id`) it is in; absent, the provider's default. */
  claudeDirId?: number;
}

export interface RewindPlace {
  /** `DriverStart.rewind.at`, and `until` of a page that shows the conversation as the rewind leaves it. */
  at: string;
  /** The message began the last turn, which the rewind may then name as all it drops (`dropsTurn`). */
  newest: boolean;
  /** What the composer gets back. */
  text: string;
}

export interface HistoryPage {
  /** Oldest first. */
  rows: ChatMessage[];
  /** The provider's ids of the turns the rows are of, where it has any: what `ResponseUsage.turn` names. */
  turns?: string[];
  /** What the page before this one is asked with, or null at the start of the conversation. */
  before: string | null;
  /**
   * The provider has nothing of the conversation: it was deleted, or never
   * had a turn. Then `rows` is empty, and says nothing of what was in it.
   */
  gone?: true;
}

/** What a session can be asked beside its turns: a provider has each of these or lacks it. */
export interface SessionControls {
  /** Changes the model from the next turn on, and how hard it thinks where the provider has levels of it. */
  setModel(model: string, effort?: string): Promise<void>;
  /**
   * Changes the permission mode at once, mid-turn included, or from the next
   * turn on where the agent cannot do that; a row then says so. The request
   * leaves before this returns.
   */
  setMode(mode: PermissionMode): Promise<void>;
  /** The slash commands the agent honours, or null when it cannot say. */
  commands(): Promise<SessionCommand[] | null>;
  /** The full breakdown of the context, asked on the side: no turn, nothing in the transcript. */
  contextReport(): Promise<TakenContextReport>;
  /** Stops one background task or subagent; false when the agent cannot be asked to. */
  stopTask(taskId: string): Promise<boolean>;
  mcp: McpControls;
}

/** A session's MCP servers. Every call rejects, never silently does nothing, where the agent cannot do it. */
export interface McpControls {
  servers(config: McpConfigSnapshot | undefined, timeoutMs: number): Promise<McpServerRow[]>;
  reconnect(name: string): Promise<void>;
  toggle(name: string, enabled: boolean): Promise<void>;
  /** Starts a server's login and answers the URL the user finishes it at. */
  login(name: string): Promise<{ authUrl: string }>;
  /** Connects a server just added to the config. */
  reload(): Promise<void>;
}

/** The session did not answer the MCP status request within its timeout. */
export class McpStatusTimeoutError extends Error {}

/** One running agent. */
export interface DriverSession extends Partial<SessionControls> {
  /** Resolves once the agent's process has finished, which can be well after `close()`. Never rejects. */
  readonly exited: Promise<void>;
  /** Hands the agent the user's next message; mid-turn, the agent decides when to take it up. */
  send(turn: UserTurn): void;
  /**
   * Cuts the turn short. `stopping`: the session is closed right after, so
   * nothing about what ran in the turn is reported any more.
   */
  interrupt(opts?: { stopping?: boolean }): Promise<void>;
  /** Cancels what holds the turn (`Hold`), leaving the answer as it is. There where a hold can be cancelled. */
  cancelHold?(): Promise<void>;
  /**
   * The Runner lets the session go. The agent's input ends, and whatever it
   * still says is drained unread: a revive may already run a new session
   * under the same id. A row the driver was holding back goes out first.
   */
  close(): void;
  /** Ends a process that did not exit after `close()`. */
  kill(): void;
  /** The call that launched a background task, by its tool_use id. */
  launchingCall?(toolUseId: string): LaunchingCall | undefined;
  /** Plays a compaction for the dev route, as if the agent had reported it. */
  simulateCompaction?(outcome: SimulatedCompactionOutcome, seconds: number, preTokens: number | null): void;
}

/** What a session starts with. */
export interface DriverStart {
  sessionId: string;
  cwd: string;
  /** One of the driver's own `modes`. */
  permissionMode: PermissionMode;
  model?: string;
  /** How hard the model thinks, in the provider's own word; absent, the model's default. */
  effort?: string;
  /** The conversation to continue: `sessionId` itself, or with `fork` another one, copied. */
  resume?: string;
  fork: boolean;
  /**
   * With `resume`: the provider's own id of the conversation, as
   * `providerSession` told it. Absent when none was ever told.
   */
  providerSessionId?: string;
  /** With `resume`: go on from the entry `at`, dropping what follows; `dropsTurn` is the turn that must be all of it. */
  rewind?: { at: string; dropsTurn?: string };
  /** The Claude directory the session runs under; absent, the agent's own default. */
  claudeDirId?: number;
  /** Orbital's addition to the system prompt. */
  appendix: string | null;
  tools: DriverTools;
  /**
   * Serves these tools to the session's agent over HTTP, for an agent that
   * takes none in-process: usually `orbitalTools(sessionId, tools)`. What it
   * gives ends with this run of the session, whether or not the driver
   * revokes it. A tool's `beforeCall` is asked there, with what the driver's
   * `identify` says of the call; asking the user, by each tool's `asks`, is
   * the driver's to do. Absent where Orbital serves nothing. Throws once the session is over.
   */
  issueToolServer?: (tools: SessionTools, opts?: ToolServerOptions) => IssuedToolServer;
}

/** The tools Orbital gives a session: what backs its own, and what the features that are on add. */
export interface DriverTools {
  spawn?: Spawner;
  keeper?: SessionKeeper;
  control?: ControlCall;
  extra?: SessionTools;
  getDeviceName?: (id: string) => string | null;
  labsOn?: (key: string) => boolean;
}

export interface UserTurn {
  text: string;
  images: { mediaType: string; base64: string }[];
  /** The uuid the turn's entry is written under. */
  uuid?: string;
}

/** The Runner, as one session's driver sees it. */
export interface DriverHost {
  /** Tells the Runner, which acts on it before this returns. Await it for `turnEnded`, whose handling can take time. */
  emit(event: DriverEvent): void | Promise<void>;
  /** Parks the agent until the user answers. Parked before this returns. */
  decide(request: DecisionRequest): Promise<DecisionResult>;
  /** The next number for a row's id, unique in this server. */
  nextSeq(): number;
  /** The user message that started the turn in flight, or null between turns. */
  turnPrompt(): string | null;
  /** Where the images in a message are kept; absent, they are dropped. */
  images?: ImageWriter;
}

export interface DecisionRequest {
  /** What an answer has to name to be accepted. */
  id: string;
  kind: Exclude<DecisionKind, 'view'>;
  toolName: string;
  input: Record<string, unknown>;
  /** What the call would do. */
  action: ToolAction;
  /**
   * Set when a subagent asks. `call` is the main-chain call its time is
   * counted in, or null while unknown; asked when the answer comes, since
   * the agent's start may be reported after its ask.
   */
  agent: { call(): string | null } | null;
  /** The agent's own wording of the ask, each part only where it sent one. */
  title?: string;
  displayName?: string;
  description?: string;
  /** What of the ask lies outside the agent's sandbox; absent for one that is about no sandbox. */
  crossing?: Crossing;
  /** The ask must open on its decline option. */
  defaultToNo?: boolean;
  /** The agent takes a yes for the rest of the session too. */
  offersSession?: boolean;
  /** Aborted when the agent no longer waits for the answer. */
  signal: AbortSignal;
}

/**
 * `byUser`: a person answered this very ask, rather than a rule, an
 * interrupt or the session's end. `forSession` goes with an ask that
 * `offersSession`. `message` is the refusal in words whoever refused;
 * `reason` is there only when the user typed one, for an agent that takes no
 * words with a no.
 */
export type DecisionResult =
  | { allowed: true; input?: Record<string, unknown>; byUser?: true; forSession?: true }
  | { allowed: false; message: string; byUser?: true; reason?: string };

/**
 * Everything a driver tells the Runner. Unless an event names an `agent`, it
 * is about the session's main loop. `entry`, `task` and `turnResult`'s
 * `modelUsage` carry the agent's own payload, which the Runner hands on unread
 * (spec § 2a, Callbacks with Claude's payloads).
 */
export type DriverEvent =
  /** The agent is up, and took the rewind it was started with, if any. */
  | { type: 'ready'; model: string | null }
  /** The provider's own id of the conversation, where it is not Orbital's: what `DriverStart.providerSessionId` resumes. */
  | { type: 'providerSession'; id: string }
  /** It refused the rewind it was started with, in its own words. `exited` follows. */
  | { type: 'rewindRefused'; message: string }
  /** Its process is gone; `failure` when that was not on its own terms. */
  | { type: 'exited'; failure: { error: unknown } | null }
  /** The turn runs, whoever started it. Repeated with every message of it. */
  | { type: 'turnRunning' }
  /** The model answers: what held the turn before is behind it, and a message that waited is what runs now. */
  | { type: 'answering' }
  /** The running turn took a message sent during it, so none of its own follows. `uuid` is the message's. */
  | { type: 'messageTaken'; uuid: string }
  /** The agent's own word on whether it is busy, background agents it waits for included. */
  | { type: 'busy'; busy: boolean }
  /** What runs beside the answer changed; null when nothing does any more. */
  | { type: 'held'; hold: Hold | null }
  /** The agent finished the turn. `turnEnded` follows once the context is measured. */
  | { type: 'turnResult'; usage: unknown; modelUsage: unknown }
  /** The turn is over, with the error its last message carried, if any. The one event to await. */
  | { type: 'turnEnded'; error: string | null; loginLost: boolean }
  | DriverStream
  | DriverDelta
  /** One complete message, as the rows it becomes. */
  | { type: 'message'; agent: string | null; rows: ChatMessage[] }
  /** A row that is no part of the conversation: the agent speaking for itself, a compaction's mark. */
  | { type: 'notice'; row: ChatMessage }
  /** A main-loop message as its transcript entry. */
  | { type: 'entry'; entry: TranscriptEntry }
  /** Main-loop tool calls that began, and those that have their result. */
  | { type: 'toolCalls'; opened: string[]; settled: string[] }
  /** A subagent's or a background task's life changed. */
  | { type: 'task'; event: TaskEvent }
  /** Where the task a call launched writes its output. */
  | { type: 'taskOutput'; toolUseId: string; path: string }
  /** `compactWindow` is the window the session compacts against, absent where the provider did not say. */
  | { type: 'contextUsed'; tokens: number; compactWindow?: number }
  /** What answers took that were not told of before; `DriverHistory.usage` has the same. */
  | { type: 'usage'; responses: ResponseUsage[] }
  | CompactionStep
  /** The plan's usage limits were reported; `rejected` when one of them stopped the turn, `usage` when the report says how much is used. */
  | { type: 'limit'; rejected: RejectedLimit | null; usage: EventUsage | null }
  /** A login the session needs is gone: the agent's own, or Claude Design's. `text` is what it said. */
  | { type: 'loginLost'; kind: LoginKind; text: string; timestamp?: string; uuid?: string };

export type CompactionStep = { type: 'compaction' } & (
  | { step: 'started'; at: number; trigger: 'manual' | 'auto' }
  /** `sizes` once the agent said how much there was and how much is left. It can come twice, first without. */
  | { step: 'succeeded'; sizes: { preTokens: number | null; postTokens: number | null } | null }
  | { step: 'failed'; error: string | null; trigger: 'manual' | 'auto'; durationMs: number | null }
);

/** The outcomes the dev simulation can play. */
export type SimulatedCompactionOutcome = 'success' | 'success_no_post_tokens' | 'failed' | 'failed_no_error';

/**
 * What kind of surface a parked decision needs. The `kind` on the envelope the
 * spec left as an extension point (spec
 * 2026-09-23-permission-and-plan-decisions-design); `view` is a generated
 * view that waits on the user (spec 2026-11-18-generated-views-design), parked
 * by its tool, never by `decisionKindFor`.
 */
export type DecisionKind = 'question' | 'permission' | 'plan' | 'view';

/**
 * One row of the session's slash-command list, as the composer's popup needs
 * it — the SDK's `SlashCommand` with the empties dropped, so a command with no
 * argument hint carries no field rather than an empty string the UI would then
 * have to test for. `source` is not here: it is the *route* that attributes
 * one, by matching these names against the filesystem catalog.
 */
export interface SessionCommand {
  name: string;
  description: string;
  /** Whose it is, where the provider says; absent, its own. */
  source?: 'user' | 'project' | 'built-in';
  argumentHint?: string;
  aliases?: string[];
}

/**
 * The report a live query was asked for from the context read-out, or why
 * there is none (spec 2026-11-19-context-report-dialog-design § Opening it
 * from the context read-out): `not_running` — no live query to ask (ended,
 * asleep, still starting); `unsupported` — a query without the control
 * request; `timeout` — no answer in time; `failed` — the CLI refused, or
 * answered with nothing `contextReportFromControl` could read. A `failed`
 * carries what went wrong, for the error log: the CLI's own words as
 * `message`, and the refusal's stack or the unreadable answer as `detail`.
 * The route's wire answer is `ContextReportAnswer` in `shared/`.
 */
export type TakenContextReport =
  | { report: ContextReport }
  | { error: 'not_running' | 'unsupported' | 'timeout' }
  | { error: 'failed'; message: string; detail: string | null };

/**
 * Something beside the answer itself runs in the session, and may keep its
 * turn open after the answer is finished: a *held turn*. The driver says what
 * runs; what follows from it — the message that waits behind, the hand-over to
 * its turn, the status — is the runner's.
 */
export interface Hold {
  /**
   * It runs after the answer, so the turn's end waits for it and a message
   * sent now waits behind it. False for what runs inside the turn.
   */
  turn: boolean;
  /** The row that names it, or null while it has not run long enough to show. */
  notice: HoldNotice | null;
}

export interface HoldNotice {
  /** The one id every change of the row goes out under. */
  id: string;
  /** What runs, and whether the user can cancel it. The messages waiting are the runner's to add. */
  hook: Omit<LiveHookNotice, 'messagesWaiting' | 'waiting'>;
}

/** Text one loop's message grew by: the row it belongs to and where in the row it starts. */
export interface DriverDelta {
  type: 'delta';
  /** The subagent streaming it, by the id its messages carry; null for the main loop. */
  agent: string | null;
  /** The row's id. The complete message that follows wears it too, and so replaces the streamed row. */
  id: string;
  role: 'assistant' | 'thinking';
  offset: number;
  text: string;
  model?: string;
}

/**
 * Where one loop's streamed message stands: it began, one of its blocks is
 * whole, or nothing more is coming. At each the text held so far goes out.
 */
export interface DriverStream {
  type: 'stream';
  agent: string | null;
  at: 'start' | 'blockEnd' | 'end';
}
